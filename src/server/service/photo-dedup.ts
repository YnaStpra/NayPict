import { createHash } from 'crypto';
import { and, desc, eq } from 'drizzle-orm';
import { type Photo, photoTab } from '@/server/entity/photo';
import { albumTab } from '@/server/entity/album';
import { albumPhotoTab } from '@/server/entity/album-photo';
import { type PhotoDuplicateGroupVo, type PhotoVo } from '@/server/entity/vo/photo';
import { PhotoStatusEnum } from '@/server/enums/photo-enum';
import { readOrm } from '@/server/infra/db';
import {
  calculateVisualSimilarity,
  createVisualSignature,
  type VisualSignature,
} from '@/server/lib/perceptual-similarity';
import { albumService } from '@/server/service/album-service';
import { exifService } from '@/server/service/exif-service';
import { fileService } from '@/server/service/file-service';
import { storageService } from '@/server/service/storage-service';
import { formatHttpUrl } from '@/lib/url';
import { type Storage } from '@/server/entity/storage';
import { type File as PhotoFile } from '@/server/entity/file';
import { type Exif } from '@/server/entity/exif';

const duplicateGroupsCache = new Map<string, { data: PhotoDuplicateGroupVo[]; expires: number }>();

export function invalidateDuplicateGroupsCache(): void {
  duplicateGroupsCache.clear();
}

export interface DuplicateFormatterDeps {
  stripCopySuffix: (filename: string) => string;
  toPhotoVo: (
    photo: Photo,
    files: PhotoFile[],
    fileStorage?: Storage,
    domain?: string,
    exifRow?: Exif | null,
    currentUserId?: string,
    albums?: { albumId: string; name: string }[],
    isPinned?: boolean,
    isGridList?: boolean
  ) => PhotoVo;
}

interface DuplicateCluster {
  ids: string[];
  reasons: Set<string>;
  hasExact: boolean;
}

// Auto-detect duplicate photos based on checksum, normalized filename, dimensions+size, or perceptual visual similarity.
export async function findDuplicatePhotoGroups(
  deps: DuplicateFormatterDeps,
  userId?: string,
  albumId?: string
): Promise<PhotoDuplicateGroupVo[]> {
  const cacheKey = `${userId || 'all'}:${albumId || 'global'}`;
  const cached = duplicateGroupsCache.get(cacheKey);
  if (cached && Date.now() < cached.expires) {
    return cached.data;
  }

  // IDOR protection: verify album ownership when scanning inside a specific album
  if (albumId && userId) {
    const [album] = await readOrm
      .select({ albumId: albumTab.albumId })
      .from(albumTab)
      .where(and(eq(albumTab.albumId, albumId), eq(albumTab.userId, userId)))
      .limit(1);
    if (!album) {
      return [];
    }
  }

  const whereList = [eq(photoTab.status, PhotoStatusEnum.NORMAL)];
  if (userId) {
    whereList.push(eq(photoTab.userId, userId));
  }

  let list: Photo[] = [];
  if (albumId) {
    const rows = await readOrm
      .select({ photo: photoTab })
      .from(photoTab)
      .innerJoin(albumPhotoTab, eq(photoTab.photoId, albumPhotoTab.photoId))
      .where(and(eq(albumPhotoTab.albumId, albumId), ...whereList))
      .orderBy(desc(photoTab.takenTime), desc(photoTab.photoId))
      .limit(2000);
    list = rows.map((r) => r.photo);
  } else {
    list = await readOrm
      .select()
      .from(photoTab)
      .where(and(...whereList))
      .orderBy(desc(photoTab.takenTime), desc(photoTab.photoId))
      .limit(2000);
  }

  if (!list.length) {
    duplicateGroupsCache.set(cacheKey, { data: [], expires: Date.now() + 60000 });
    return [];
  }

  const isVideoItem = (p: Photo) => p.type?.startsWith('video/') || false;
  const clusters: DuplicateCluster[] = [];
  const clusterByPhotoId = new Map<string, DuplicateCluster>();

  const mergeClusters = (c1: DuplicateCluster, c2: DuplicateCluster) => {
    for (const id of c2.ids) {
      if (!c1.ids.includes(id)) c1.ids.push(id);
      clusterByPhotoId.set(id, c1);
    }
    for (const r of c2.reasons) {
      c1.reasons.add(r);
    }
    if (c2.hasExact) c1.hasExact = true;
    const idx = clusters.indexOf(c2);
    if (idx !== -1) clusters.splice(idx, 1);
  };

  const addExactPair = (id1: string, id2: string, reason: string) => {
    const c1 = clusterByPhotoId.get(id1);
    const c2 = clusterByPhotoId.get(id2);
    if (!c1 && !c2) {
      const created: DuplicateCluster = { ids: [id1, id2], reasons: new Set([reason]), hasExact: true };
      clusters.push(created);
      clusterByPhotoId.set(id1, created);
      clusterByPhotoId.set(id2, created);
    } else if (c1 && !c2) {
      c1.ids.push(id2);
      c1.reasons.add(reason);
      c1.hasExact = true;
      clusterByPhotoId.set(id2, c1);
    } else if (!c1 && c2) {
      c2.ids.push(id1);
      c2.reasons.add(reason);
      c2.hasExact = true;
      clusterByPhotoId.set(id1, c2);
    } else if (c1 && c2 && c1 !== c2) {
      mergeClusters(c1, c2);
      c1.reasons.add(reason);
      c1.hasExact = true;
    }
  };

  const groupExactMatches = (keyFn: (p: Photo) => string | null, reason: string) => {
    const map = new Map<string, string[]>();
    for (const p of list) {
      const key = keyFn(p);
      if (key) {
        const arr = map.get(key) ?? [];
        arr.push(p.photoId);
        map.set(key, arr);
      }
    }
    for (const [, pIds] of map.entries()) {
      if (pIds.length >= 2) {
        for (let i = 1; i < pIds.length; i++) {
          addExactPair(pIds[0], pIds[i], reason);
        }
      }
    }
  };

  groupExactMatches((p) => p.checksum || null, 'Identical Checksum');
  groupExactMatches((p) => {
    if (!p.name || !p.width || !p.height) return null;
    const cleanName = deps.stripCopySuffix(p.name);
    if (cleanName.length < 3) return null;
    return `${isVideoItem(p) ? 'v' : 'i'}:${cleanName}:${p.width}x${p.height}`;
  }, 'Exact Duplicate File Copy');
  groupExactMatches(
    (p) => (p.width && p.height && p.size ? `${isVideoItem(p) ? 'v' : 'i'}:${p.width}x${p.height}:${p.size}` : null),
    'Identical Resolution & File Size'
  );

  const sigMap = new Map<string, VisualSignature>();
  for (const p of list) {
    if (p.thumbHash) {
      const sig = createVisualSignature(p.photoId, p.thumbHash);
      if (sig) sigMap.set(p.photoId, sig);
    }
  }

  const canJoinCluster = (cluster: DuplicateCluster, candidateId: string, minSim = 0.94): boolean => {
    const candSig = sigMap.get(candidateId);
    if (!candSig) return false;
    for (const memberId of cluster.ids) {
      if (memberId === candidateId) continue;
      const memberSig = sigMap.get(memberId);
      if (!memberSig) return false;
      if (calculateVisualSimilarity(memberSig, candSig) < minSim) return false;
    }
    return true;
  };

  const addVisualPair = (idA: string, idB: string, reason: string, joinMinSim: number) => {
    const cA = clusterByPhotoId.get(idA);
    const cB = clusterByPhotoId.get(idB);

    if (!cA && !cB) {
      const created: DuplicateCluster = { ids: [idA, idB], reasons: new Set([reason]), hasExact: false };
      clusters.push(created);
      clusterByPhotoId.set(idA, created);
      clusterByPhotoId.set(idB, created);
    } else if (cA && !cB) {
      if (canJoinCluster(cA, idB, joinMinSim)) {
        cA.ids.push(idB);
        cA.reasons.add(reason);
        clusterByPhotoId.set(idB, cA);
      }
    } else if (!cA && cB) {
      if (canJoinCluster(cB, idA, joinMinSim)) {
        cB.ids.push(idA);
        cB.reasons.add(reason);
        clusterByPhotoId.set(idA, cB);
      }
    } else if (cA && cB && cA !== cB) {
      if (cA.ids.every((id) => canJoinCluster(cB, id, joinMinSim))) {
        mergeClusters(cA, cB);
        cA.reasons.add(reason);
      }
    }
  };

  const validImageList = list
    .filter((p) => !isVideoItem(p) && sigMap.has(p.photoId))
    .sort((a, b) => sigMap.get(a.photoId)!.aspectRatio - sigMap.get(b.photoId)!.aspectRatio);

  for (let i = 0; i < validImageList.length; i++) {
    const pA = validImageList[i];
    const sigA = sigMap.get(pA.photoId)!;
    for (let j = i + 1; j < validImageList.length; j++) {
      const pB = validImageList[j];
      const sigB = sigMap.get(pB.photoId)!;
      const maxAr = Math.max(sigA.aspectRatio, sigB.aspectRatio);
      if (maxAr > 0 && (sigB.aspectRatio - sigA.aspectRatio) / maxAr > 0.035) {
        break;
      }
      if (calculateVisualSimilarity(sigA, sigB) >= 0.965) {
        addVisualPair(pA.photoId, pB.photoId, 'Visual Similarity (Perceptual Match)', 0.94);
      }
    }
  }

  const videoList = list.filter((p) => isVideoItem(p) && sigMap.has(p.photoId));
  for (let i = 0; i < videoList.length; i++) {
    const vA = videoList[i];
    const sigA = sigMap.get(vA.photoId)!;
    for (let j = i + 1; j < videoList.length; j++) {
      const vB = videoList[j];
      if (vA.width !== vB.width || vA.height !== vB.height) continue;
      const sigB = sigMap.get(vB.photoId)!;
      if (calculateVisualSimilarity(sigA, sigB) >= 0.975) {
        addVisualPair(vA.photoId, vB.photoId, 'Video Visual & Resolution Match', 0.95);
      }
    }
  }

  const validClusters = clusters.filter((c) => c.ids.length >= 2);
  if (!validClusters.length) {
    return [];
  }

  const duplicatePhotoIds = Array.from(new Set(validClusters.flatMap((c) => c.ids)));
  const duplicatePhotoIdSet = new Set(duplicatePhotoIds);
  const duplicatePhotoMap = new Map<string, Photo>(
    list.filter((p) => duplicatePhotoIdSet.has(p.photoId)).map((p) => [p.photoId, p])
  );

  const fileStorageList = await storageService.getStorageList();
  const [exifMap, fileMap, albumMap] = await Promise.all([
    exifService.listByPhotoIds(duplicatePhotoIds),
    fileService.listByPhotoIds(duplicatePhotoIds),
    albumService.listAlbumMapByPhotoIds(duplicatePhotoIds),
  ]);

  const photoVoMap = new Map<string, PhotoVo>();
  for (const photoId of duplicatePhotoIds) {
    const photo = duplicatePhotoMap.get(photoId);
    if (!photo) continue;
    const fileStorage = fileStorageList.find((item) => item.storageId === photo.storageId);
    const domain = formatHttpUrl(fileStorage?.domain);
    photoVoMap.set(
      photo.photoId,
      deps.toPhotoVo(
        photo,
        fileMap.get(photo.photoId) ?? [],
        fileStorage,
        domain,
        exifMap.get(photo.photoId) ?? null,
        userId,
        albumMap.get(photo.photoId) ?? []
      )
    );
  }

  const resultGroups: PhotoDuplicateGroupVo[] = [];
  for (const cluster of validClusters) {
    const photos = cluster.ids
      .map((id) => photoVoMap.get(id))
      .filter((p): p is PhotoVo => Boolean(p));

    if (photos.length >= 2) {
      const sortedPhotoIds = photos.map((p) => p.photoId).sort();
      const groupHash = createHash('sha1').update(sortedPhotoIds.join(',')).digest('hex').slice(0, 16);
      resultGroups.push({
        groupId: `dup-${groupHash}`,
        similarityType: cluster.hasExact ? 'checksum' : 'visual',
        photos,
      });
    }
  }

  resultGroups.sort((a, b) => {
    if (b.photos.length !== a.photos.length) {
      return b.photos.length - a.photos.length;
    }
    const timeA = a.photos[0]?.takenTime ? new Date(a.photos[0].takenTime).getTime() : 0;
    const timeB = b.photos[0]?.takenTime ? new Date(b.photos[0].takenTime).getTime() : 0;
    return timeB - timeA;
  });

  duplicateGroupsCache.set(cacheKey, { data: resultGroups, expires: Date.now() + 60000 });
  return resultGroups;
}
