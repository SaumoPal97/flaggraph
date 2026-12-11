// Narration, one entry per scene. Every number here is from the verified runs in the repository.
export const LINES = {
  intro: "Feature flags make shipping safe. But once a flag is fully rolled out, the switch, and the dead code behind it, usually stay forever. Big companies like Uber built in-house systems to clean them up automatically. FlagGraph brings that to every team, powered by Relate.",
  analyze: "Paste any GitHub URL, or put our address in front of it. FlagGraph pulls the code into your browser, parses it with tree-sitter, and builds a graph in Relate, compiled to WebAssembly. No server. No install.",
  flag: "For every flag, Relate follows its value through config fields, call arguments and parameters, to each branch it decides. A naive cleanup would delete the legacy checkout pipeline here. The graph sees that the replay tool still calls it, and keeps it.",
  graph: "This is the graph itself, in Relate: a hundred and seven nodes, in a single file. One Cypher path query follows the legacy tax flag to the branch it decides. A second, with all and any, finds what loses its last caller: legacyTax, then roundCents, which only legacyTax called.",
  grafana: "On Grafana's real flag registry, thirty shipped toggles are still checked in the frontend. Removing them deletes eight hundred and seventy six lines. One toggle alone leaves seven hundred and eighty one, across fifty one files. Click any box in its graph to see the exact code that dies, linked to GitHub.",
  agent: "Any coding agent can make the edit over M C P. FlagGraph hands it the plan, then verifies the result with nine graph checks. No L L M. In one of our test runs the agent left an unused variable behind. Now verify catches that too.",
  verify: "Or paste any pull request. This is a real Unleash cleanup, written by Copilot. FlagGraph rebuilds both versions in the browser, infers which flag was retired, and finds what the PR missed: a component left behind with no callers. It is still in Unleash today.",
  relate: "Every number here is a Cypher query, run by Relate inside your tab. The same graph powers the command line, the M C P server, and the browser.",
  outro: "FlagGraph. Find stale flags, and delete them safely. Try it on your own repo.",
};
