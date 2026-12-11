import { loadTypeScript } from "./load-typescript.mjs";

const { AtlasConfigDefaults } = (await loadTypeScript("src/repository/AtlasConfigDefaults.ts"))({});

// The real repository loads independent snapshots and saves synchronously.
export function createConfigStore() {
  let stored = new AtlasConfigDefaults().createDefaultConfig();
  const h = { reads: 0, writes: [] };
  h.repository = {
    load() {
      h.reads++;
      if (h.readError) { throw h.readError; }
      return structuredClone(stored);
    },
    save(config) {
      if (h.writeError) { throw h.writeError; }
      stored = structuredClone(config);
      h.writes.push(structuredClone(config));
    },
  };
  h.stored = () => structuredClone(stored);
  h.replaceStored = config => { stored = structuredClone(config); };
  return h;
}
