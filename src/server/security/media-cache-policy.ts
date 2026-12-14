import { FileTypeEnum } from "@/server/enums/file-enum";
import {
  PhotoStatusEnum,
  PhotoVisibilityEnum,
} from "@/server/enums/photo-enum";

interface MediaCachePolicyInput {
  status: number;
  visibility: number;
  inArchivedAlbum: boolean;
  hasActiveAlbum: boolean;
  fileType: number;
  isVideo: boolean;
}

export function isMediaRestricted({
  status,
  visibility,
  inArchivedAlbum,
  hasActiveAlbum,
}: MediaCachePolicyInput): boolean {
  return (
    status === PhotoStatusEnum.DELETE ||
    visibility === PhotoVisibilityEnum.ARCHIVED ||
    inArchivedAlbum ||
    (visibility === PhotoVisibilityEnum.ALBUM_ONLY && !hasActiveAlbum)
  );
}

export function isMediaCacheable(input: MediaCachePolicyInput): boolean {
  return (
    !isMediaRestricted(input) &&
    (input.fileType !== FileTypeEnum.ORIGINAL || input.isVideo)
  );
}
