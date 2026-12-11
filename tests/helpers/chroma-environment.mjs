export function createChromaEnvironment() {
  const collections = new Map();
  const calls = [];
  const faults = {};
  const notFound = name => Object.assign(new Error(`${name} not found`), { name: "ChromaNotFoundError" });
  function makeCollection(initialName) {
    let name = initialName;
    const collection = {
      get name() { return name; },
      rows: new Map(),
      async upsert(input) {
        calls.push(["upsert", name, structuredClone(input)]);
        input.ids.forEach((id, index) => collection.rows.set(id, {
          embedding: input.embeddings[index], document: input.documents[index], metadata: input.metadatas[index],
        }));
      },
      async query(input) {
        calls.push(["query", name, input]);
        return collection.queryResult ?? { ids: input.queryEmbeddings.map(() => []), documents: [], metadatas: [], distances: [] };
      },
      async delete(input) {
        calls.push(["delete", name, input]);
        for (const [id, row] of collection.rows) {
          if (input.ids?.includes(id) || input.where?.sourceId === row.metadata?.sourceId) { collection.rows.delete(id); }
        }
      },
      async modify({ name: next }) {
        calls.push(["rename", name, next]);
        await faults.beforeModify?.(name, next);
        if (collections.has(next) && collections.get(next) !== collection) { throw new Error("Collection already exists"); }
        collections.delete(name);
        name = next;
        collections.set(name, collection);
      },
      async count() { return collection.rows.size; },
    };
    collections.set(name, collection);
    return collection;
  }
  const client = {
    async getCollection({ name }) {
      await faults.beforeGet?.(name);
      if (!collections.has(name)) { throw notFound(name); }
      return collections.get(name);
    },
    async getOrCreateCollection(input) {
      calls.push(["getOrCreate", input]);
      return collections.get(input.name) ?? makeCollection(input.name);
    },
    async deleteCollection({ name }) {
      calls.push(["deleteCollection", name]);
      await faults.beforeDelete?.(name);
      if (!collections.delete(name)) { throw notFound(name); }
    },
  };
  return { collections, calls, faults, client, makeCollection, service: { ensureReady: async () => client } };
}
