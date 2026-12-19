/** Where the job is, as stated on the posting; city is null for remote and country-only jobs. */
export interface JobLocation {
  city: string | null;
  region: string | null;
  country: string | null;
  rawText: string;
  isRemote: boolean;
}
