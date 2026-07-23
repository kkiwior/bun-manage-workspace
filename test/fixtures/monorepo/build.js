import { appendFileSync } from "node:fs";
import { basename } from "node:path";

const log = process.env.BMW_FIXTURE_LOG ?? "../../build.log";
appendFileSync(log, basename(process.cwd()) + "\n");
