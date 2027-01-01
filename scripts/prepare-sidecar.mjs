import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const isDebug = process.argv.includes("--debug");
const profile = isDebug ? "debug" : "release";

const rustcInfo = execSync("rustc -vV", { encoding: "utf8" });
const hostLine = rustcInfo
  .split(/\r?\n/)
  .find((line) => line.startsWith("host:"));
if (!hostLine) {
  throw new Error("Could not detect Rust host target triple from `rustc -vV`.");
}
const triple = hostLine.slice("host:".length).trim();
const ext = process.platform === "win32" ? ".exe" : "";

const cargoArgs = ["build", "-p", "nyatat-mcp", "--bin", "nyatat-cli"];
if (!isDebug) {
  cargoArgs.push("--release");
}
console.log(`[prepare-sidecar] Running: cargo ${cargoArgs.join(" ")}`);
execSync(`cargo ${cargoArgs.join(" ")}`, { cwd: rootDir, stdio: "inherit" });

const metaRaw = execSync("cargo metadata --no-deps --format-version 1", {
  cwd: rootDir,
  encoding: "utf8",
});
const targetDir = JSON.parse(metaRaw).target_directory;
const srcBin = path.join(targetDir, profile, `nyatat-cli${ext}`);
const destDir = path.join(rootDir, "src-tauri", "binaries");
const destBin = path.join(destDir, `nyatat-cli-${triple}${ext}`);
const staleBin = path.join(destDir, `nyatat-${triple}${ext}`);

if (fs.existsSync(staleBin)) {
  fs.rmSync(staleBin, { force: true });
}

if (!fs.existsSync(srcBin)) {
  throw new Error(`Expected built binary not found at: ${srcBin}`);
}

fs.mkdirSync(destDir, { recursive: true });
fs.copyFileSync(srcBin, destBin);
if (process.platform !== "win32") {
  fs.chmodSync(destBin, 0o755);
}

console.log(`[prepare-sidecar] Staged sidecar: ${destBin}`);
