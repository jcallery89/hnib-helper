import { defineConfig, type Plugin } from "vite";
import preact from "@preact/preset-vite";

// Every production build gets a unique id. It is baked into the bundle
// (__BUILD_ID__) and published next to index.html as version.json, so a page
// loaded from a stale cache can notice that a newer build is on the server and
// reload itself onto it. No manual cache flush or hard refresh needed.
function buildId(command: string): string {
  if (command !== "build") return "dev";
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function versionFile(id: string): Plugin {
  return {
    name: "hnib-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ build: id }) + "\n",
      });
    },
  };
}

// base: './' makes all asset paths relative so the built bundle works whether it
// lives at the SiteGround domain root (public_html/) or a subfolder
// (public_html/tournament/) with no .htaccess rewrites.
export default defineConfig(({ command }) => {
  const id = buildId(command);
  return {
    base: "./",
    define: { __BUILD_ID__: JSON.stringify(id) },
    plugins: [preact(), versionFile(id)],
    test: {
      globals: true,
      environment: "node",
      include: ["test/**/*.test.ts"],
    },
  };
});
