export const candidateVersion = "0.1.0-rc.1";

if (candidateVersion.length > 64 || !/^0\.1\.0-rc\.[1-9]\d*$/.test(candidateVersion)) {
  throw new Error("Expected an exact post-RC0 Pylons candidate pin");
}
