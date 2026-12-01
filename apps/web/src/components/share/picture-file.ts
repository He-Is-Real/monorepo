import { formatBytes } from './media-file';
import { encodeWebp, type Encoded } from './picture-encode';

/**
 * A photo the person chose for their story's picture (image-panel.tsx), read the right way up
 * and re-encoded to WebP on a canvas (picture-encode.ts), so no metadata leaves the device. It is
 * checked for its shape (1:3..3:1) and, once prepared, the largest picture file.
 */

/** A file as the upload request knows it again (upload-request.ts). */
export interface FileFacts {
  name: string;
  size: number;
  lastModified: number;
}

/** A photo chosen for a video's thumbnail, the right way up, kept in this tab only. */
export interface Photo {
  /** A blob: link to the chosen file, for the cropper. */
  url: string;
  bitmap: ImageBitmap;
  file: FileFacts;
}
export const release = (photo: Photo) => {
  photo.bitmap.close();
  URL.revokeObjectURL(photo.url);
};

export interface Prepared {
  blob: Blob;
  url: string;
  width: number;
  height: number;
  /** The chosen file, as upload-request.ts knows it again. */
  file: FileFacts;
  /** The photo it was cut from (a video's thumbnail): "Change how it's cropped". */
  photo?: Photo;
}

/** What the person reads when their prepared picture is over the largest picture file. */
export const tooLarge = (size: number | null, maxBytes: number | null) =>
  size !== null && maxBytes !== null
    ? `This picture is too large: ${formatBytes(size)} once prepared, and the most we can take is ${formatBytes(maxBytes)}. Please choose a smaller one.`
    : 'This picture is too large. Please choose a smaller one.';

export const factsOf = (file: File): FileFacts => ({
  name: file.name,
  size: file.size,
  lastModified: file.lastModified,
});

/** The chosen photo the right way up, or a plain reason it can't be read. */
export async function decode(file: File): Promise<ImageBitmap | string> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return 'We can’t read that file as a picture. Choose a JPEG, PNG or WebP photo.';
  }
}

/** The encoded picture, ready to add, or a plain reason (over the largest picture file). */
export function ready(
  encoded: Encoded | string,
  file: FileFacts,
  maxBytes: number,
): Prepared | string {
  if (typeof encoded === 'string') return encoded;
  if (encoded.blob.size > maxBytes)
    return tooLarge(encoded.blob.size, maxBytes);
  return {
    blob: encoded.blob,
    url: URL.createObjectURL(encoded.blob),
    width: encoded.width,
    height: encoded.height,
    file,
  };
}

/** Re-encodes the whole photo to WebP (no metadata), or answers a plain reason it can't be used. */
export async function prepare(
  file: File,
  maxBytes: number,
): Promise<Prepared | string> {
  const bitmap = await decode(file);
  if (typeof bitmap === 'string') return bitmap;
  const { width, height } = bitmap;
  if (width > height * 3) {
    bitmap.close();
    return 'That picture is too wide. Choose one no more than 3 times as wide as it is tall, or crop it first.';
  }
  if (height > width * 3) {
    bitmap.close();
    return 'That picture is too tall. Choose one no more than 3 times as tall as it is wide, or crop it first.';
  }
  const encoded = await encodeWebp(bitmap, { x: 0, y: 0, width, height });
  bitmap.close();
  return ready(encoded, factsOf(file), maxBytes);
}
