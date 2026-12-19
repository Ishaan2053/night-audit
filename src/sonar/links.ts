/** SonarQube Cloud's pages. The Free plan has no other host. */
export const SONARCLOUD = "https://sonarcloud.io";

/** The page of one issue. */
export function issueUrl(projectKey: string, key: string): string {
  return `${SONARCLOUD}/project/issues?${new URLSearchParams({ id: projectKey, open: key }).toString()}`;
}

/** The page of one security hotspot. */
export function hotspotUrl(projectKey: string, key: string): string {
  return `${SONARCLOUD}/security_hotspots?${new URLSearchParams({ id: projectKey, hotspots: key }).toString()}`;
}
