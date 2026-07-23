import { appendFileSync } from "node:fs";
import { basename } from "node:path";

await new Promise((r) => setTimeout(r, 600));
const log = process.env.BMW_FIXTURE_LOG ?? "../../build.log";
appendFileSync(log, basename(process.cwd()) + "\n");
