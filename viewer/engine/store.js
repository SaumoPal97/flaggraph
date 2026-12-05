// Writes a FlagGraph into Relate (WebAssembly) and runs queries against it, keeping a log of every
// Cypher statement so the app can show exactly what Relate executed.

export class GraphStore {
  constructor(RelateDb) {
    this.db = new RelateDb();
    this.log = [];
  }

  q = (cypher, params) => {
    const t0 = performance.now();
    const env = JSON.parse(this.db.execute(cypher, params ? JSON.stringify(params) : null));
    const ms = performance.now() - t0;
    this.log.push({ cypher: cypher.replace(/\s+/g, " ").trim(), ms, rows: env.rows ? env.rows.length : 0,
      engineMs: env.elapsed_ms ?? null, error: env.error || null, at: Date.now() });
    if (this.log.length > 2000) this.log.splice(0, this.log.length - 2000);
    if (env.error) throw new Error(typeof env.error === "string" ? env.error : JSON.stringify(env.error));
    return env.rows || [];
  };

  /** graph: {nodes: {Label: [props]}, rels: {TYPE: [{s, t, ...props}]}} */
  write(graph) {
    const t0 = performance.now();
    this.q("CREATE INDEX entity_id IF NOT EXISTS FOR (n:Entity) ON (n.id)");
    for (const [label, rows] of Object.entries(graph.nodes)) {
      for (let i = 0; i < rows.length; i += 2000) {
        const batch = rows.slice(i, i + 2000).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined)));
        this.q(`UNWIND $rows AS r CREATE (n:Entity:${label}) SET n = r`, { rows: batch });
      }
    }
    for (const [type, rows] of Object.entries(graph.rels)) {
      const payload = rows.map(({ s, t, ...p }) => ({ s, t, p: Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== undefined)) }));
      for (let i = 0; i < payload.length; i += 2000) {
        this.q(`UNWIND $rows AS r MATCH (a:Entity {id: r.s}), (b:Entity {id: r.t}) CREATE (a)-[x:${type}]->(b) SET x = r.p`,
          { rows: payload.slice(i, i + 2000) });
      }
    }
    return performance.now() - t0;
  }

  /** an exported data file (CLI `flaggraph export`): {nodes: [{label, props}], links: [{source, target, type, props}]} */
  load(data) {
    const nodes = {};
    for (const n of data.nodes) (nodes[n.label] ||= []).push(n.props);
    const rels = {};
    for (const l of data.links) (rels[l.type] ||= []).push({ s: l.source, t: l.target, ...(l.props || {}) });
    return this.write({ nodes, rels });
  }

  counts() {
    return this.q("MATCH (n) WITH count(n) AS nodes MATCH ()-[r]->() RETURN nodes, count(r) AS rels")[0];
  }
}
