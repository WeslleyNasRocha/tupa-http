import * as esbuild from "esbuild";
import * as fs from "node:fs/promises";

const isWatch = process.argv.includes("--watch");
const isMinify = process.argv.includes("--minify");

const extensionBuildOptions: esbuild.BuildOptions = {
  entryPoints: ["src/extension/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  format: "cjs",
  platform: "node",
  target: "node20",
  external: ["vscode"],
  sourcemap: !isMinify,
  minify: isMinify,
  logLevel: "info",
};

const cliBuildOptions: esbuild.BuildOptions = {
  entryPoints: ["src/cli/index.ts"],
  bundle: true,
  outfile: "dist/cli.js",
  format: "cjs",
  platform: "node",
  target: "node20",
  banner: {
    js: "#!/usr/bin/env node",
  },
  sourcemap: !isMinify,
  minify: isMinify,
  logLevel: "info",
};

async function run(): Promise<void> {
  if (isWatch) {
    const [extCtx, cliCtx] = await Promise.all([
      esbuild.context(extensionBuildOptions),
      esbuild.context(cliBuildOptions),
    ]);
    await Promise.all([extCtx.watch(), cliCtx.watch()]);
    console.log("[tupa-http] Watching extension host and CLI sources...");
  } else {
    await Promise.all([
      esbuild.build(extensionBuildOptions),
      esbuild.build(cliBuildOptions),
    ]);
    await fs.chmod("dist/cli.js", 0o755).catch(() => {});
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
