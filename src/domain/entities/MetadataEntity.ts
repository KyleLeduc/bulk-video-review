export interface MetadataEntity {
  id: string
  votes: number
  /** First successful ingestion in Unix milliseconds; absent for legacy records. */
  firstIngestedAt?: number
}
