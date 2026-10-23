import { File as NativeFile } from 'expo-file-system';

/** Expo 57's native fetch expects a File/Blob, rather than the old RN { uri } part. */
export function appendUploadFile(body: FormData, field: string, upload: {
  uri: string; file?: File; name?: string | null; fileName?: string | null;
}, fallbackName: string) {
  const file = upload.file ?? new NativeFile(upload.uri);
  const name = upload.name ?? upload.fileName ?? upload.file?.name ?? fallbackName;
  // Expo fetch reads this property directly; FormData's filename argument only renames Blobs.
  if (!upload.file) Object.defineProperty(file, 'name', { value: name, writable: true });
  body.append(field, file, name);
}
