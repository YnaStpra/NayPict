// This module defines the photo business input parameter object.

interface PhotoTakenDateListBo {
  albumId?: string | null;
  // tzOffset for relative UTC offset minutes, East Eighth District is 480.
  tzOffset: number;
}

interface PhotoListBo {
  size: number;
  offset?: number | null;
  cursorPhotoId?: string | null;
  cursorTime?: string | null;
  startTakenTime?: string | null;
  endTakenTime?: string | null;
  status?: number | null;
  albumId?: string | null;
  visibility?: number | null;
  shuffle?: boolean;
  // Filter by specific photo IDs (used for random-order pagination)
  photoIds?: string[] | null;
  sortBy?: 'takenTime' | 'createTime' | 'size' | 'name' | 'type' | null;
  sortOrder?: 'asc' | 'desc' | null;
  keyword?: string | null;
  allowAllVisibility?: boolean | null;
  allowDownload?: boolean | null;
  mediaType?: 'all' | 'photo' | 'video' | null;
  locationFilter?: 'all' | 'tagged' | 'untagged' | 'ignored' | null;
}

// Input params for fetching all photo IDs in random order.
interface PhotoRandomIdListBo {
  status?: number | null;
  albumId?: string | null;
  visibility?: number | null;
  startTakenTime?: string | null;
  endTakenTime?: string | null;
  excludeVideos?: boolean;
}

interface PhotoExistsBo {
  checksum: string;
  name: string;
  size?: number;
  width?: number;
  height?: number;
  thumbHash?: string;
  duration?: number;
}

interface PhotoRecycleBo {
  photoIds: string[];
}

interface PhotoRestoreBo {
  photoIds: string[];
}

interface PhotoDeleteBo {
  photoIds: string[];
}

interface PhotoSetAllowDownloadBo {
  photoIds: string[];
  allowDownload: boolean;
}

interface PhotoSetVisibilityBo {
  photoIds: string[];
  visibility: number;
}

interface PhotoOnThisDayBo {
  month?: number | null;
  day?: number | null;
  year?: number | null;
  tzOffset?: number | null;
}

interface PhotoBatchEditBo {
  photoIds: string[];
  visibility?: number | null;
  allowDownload?: boolean | null;
  takenTime?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  altitude?: number | null;
  name?: string | null;
  nameMode?: 'set' | 'prefix' | 'suffix' | 'replace' | null;
  findText?: string | null;
  replaceText?: string | null;
}

interface PhotoAddVideoBo {
  key: string;
  storageId: string;
  name: string;
  size: number;
  type: string;
  width: number;
  height: number;
  duration?: number;
  checksum: string;
  thumbHash?: string;
  albumId?: string;
  lastModified?: number;
  allowDownload?: boolean;
  latitude?: number;
  longitude?: number;
  altitude?: number;
  takenTime?: string;
  exifJson?: string;
  posterBase64?: string;
  videoThumbnailKey?: string;
  videoThumbnailSize?: number;
}

interface PhotoMultipartInitiateBo {
  filename: string;
  fileType: string;
  storageId?: string;
}

interface PhotoMultipartPartUrlBo {
  key: string;
  uploadId: string;
  partNumber: number;
  storageId: string;
}

interface PhotoMultipartCompleteBo {
  key: string;
  uploadId: string;
  storageId: string;
  parts: { PartNumber: number; ETag: string }[];
}

interface PhotoMultipartAbortBo {
  key: string;
  uploadId: string;
  storageId: string;
}

interface PhotoPresignedPhotoUploadUrlsBo {
  filename: string;
  fileType: string;
  checksum: string;
  thumbnailType?: string;
  storageId?: string;
  size?: number;
  previewSize?: number;
  thumbnailSize?: number;
}

interface PhotoAddDirectBo {
  photoId: string;
  key: string;
  previewKey: string;
  thumbnailKey: string;
  previewSize?: number;
  thumbnailSize?: number;
  storageId: string;
  name: string;
  size: number;
  type: string;
  width: number;
  height: number;
  checksum: string;
  thumbHash?: string;
  albumId?: string;
  lastModified?: number;
  allowDownload?: boolean;
  latitude?: number;
  longitude?: number;
  altitude?: number;
  takenTime?: string;
  exifJson?: string;
  thumbnailType?: string;
}

interface PhotoRotateBo {
  photoId: string;
  angle: number;
  mode?: 'delta' | 'absolute';
}

export type {
  PhotoAddDirectBo,
  PhotoAddVideoBo,
  PhotoBatchEditBo,
  PhotoDeleteBo,
  PhotoExistsBo,
  PhotoListBo,
  PhotoMultipartAbortBo,
  PhotoMultipartCompleteBo,
  PhotoMultipartInitiateBo,
  PhotoMultipartPartUrlBo,
  PhotoOnThisDayBo,
  PhotoPresignedPhotoUploadUrlsBo,
  PhotoRandomIdListBo,
  PhotoRecycleBo,
  PhotoRestoreBo,
  PhotoRotateBo,
  PhotoSetAllowDownloadBo,
  PhotoSetVisibilityBo,
  PhotoTakenDateListBo,
};


