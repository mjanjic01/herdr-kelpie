// The line a run at a usage limit shows on its card and in the task window.
// Only Claude Code continues by itself ("limited"); `program` is the run's
// program name as the board shows it. Pure: no imports, so node --test can load it.
export function limitLine(limit, _name, program = "Claude") {
  const who = !program || program === "Claude Code" ? "Claude" : program;
  const until = limit?.until;
  return until ? `Usage limit reached · ${who} continues at ${until}` : `Usage limit reached · ${who} continues after the reset`;
}
