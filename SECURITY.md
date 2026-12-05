# Security

FlagGraph reads source code and flag exports locally; it makes no network calls of its own and calls
no LLM. The MCP server's `graph_query` tool refuses Cypher that writes. The web app runs Relate in
the browser and sends nothing anywhere.

Please report vulnerabilities privately through
[GitHub security advisories](https://github.com/SaumoPal97/flaggraph/security/advisories/new)
rather than a public issue. You will get an answer within a few days.
