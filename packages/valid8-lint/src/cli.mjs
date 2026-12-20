import { lintTarget } from "./lint.mjs";

const HELP = `valid8 lint <path-or-url> [options]

Lint an ERC-8004 agent registration file.

Options:
  --agent-uri <url>    Public agentURI URL when linting a local file
  --json               Print machine-readable JSON
  --no-domain-link     Skip the /.well-known/agent-registration.json check
  -h, --help           Show this help

Valid8: https://quicksilveralgo.com/valid8`;

export function parseArgs(argv) {
  const args = argv.slice();
  if (args[0] === "lint") args.shift();
  const options = { target: null, agentUri: null, json: false, checkDomainLink: true, help: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--no-domain-link") options.checkDomainLink = false;
    else if (arg === "--agent-uri") {
      options.agentUri = args[i + 1] ?? null;
      i += 1;
    } else if (arg.startsWith("--agent-uri=")) {
      options.agentUri = arg.slice("--agent-uri=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!options.target) {
      options.target = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return options;
}

function formatIssue(issue) {
  const mark = issue.severity === "error" ? "✖" : "⚠";
  const lines = [`${mark} ${issue.path}: ${issue.message}`];
  if (issue.fix) lines.push(`  Fix: ${issue.fix}`);
  return lines.join("\n");
}

export async function runCli(argv, io = { stdout: process.stdout, stderr: process.stderr, lint: lintTarget }) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}\n`);
    return 2;
  }
  if (options.help || !options.target) {
    io.stdout.write(`${HELP}\n`);
    return options.help ? 0 : 2;
  }
  const result = await io.lint({
    target: options.target,
    agentUri: options.agentUri,
    checkDomainLink: options.checkDomainLink,
  });
  if (options.json) {
    const { registration, ...safe } = result;
    io.stdout.write(`${JSON.stringify({ ...safe, target: options.target }, null, 2)}\n`);
    return result.ok ? 0 : 1;
  }
  const lines = [];
  for (const issue of result.errors) lines.push(formatIssue(issue));
  for (const issue of result.warnings) lines.push(formatIssue(issue));
  lines.push("");
  if (result.ok) {
    lines.push(`Valid8 lint passed: ${result.warnings.length} warning(s). ${options.target}`);
    if (result.sourceUrl) lines.push(`Domain link checked: ${result.sourceUrl} <-> /.well-known/agent-registration.json`);
  } else {
    lines.push(`Valid8 lint failed: ${result.errors.length} error(s), ${result.warnings.length} warning(s).`);
    lines.push("Valid8 docs: https://quicksilveralgo.com/valid8");
  }
  io.stdout.write(`${lines.join("\n")}\n`);
  return result.ok ? 0 : 1;
}
