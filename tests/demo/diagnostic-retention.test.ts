import { expect, test } from "bun:test";

test("private diagnostic retention under real host, fixture and logging traffic", async () => {
  const child = Bun.spawn([process.execPath, "test", "./tests/demo/diagnostic-retention-probe.ts"], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20000,
  });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (exit !== 0) throw new Error(stdout.slice(-2000) + stderr.slice(-8000));
  expect(stderr).toContain("plan-invalid c0");
  expect(stdout + stderr).not.toContain("SENTINEL");
  expect(stdout).toContain("Diagnostic retention receipt");
  console.log(stdout.trim());
}, 25000);
