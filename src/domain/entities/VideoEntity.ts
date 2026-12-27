export interface VideoEntity {
  id: string
  title: string
  thumb: string
  duration: number
  thumbUrls: string[]
  tags: string[]
  fileSizeBytes?: number
  fileType?: string
  /** Browser-reported file modification time in Unix milliseconds. */
  fileLastModifiedAt?: number
  videoWidth?: number
  videoHeight?: number
}
