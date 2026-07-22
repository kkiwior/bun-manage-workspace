import { basename } from "node:path";

const log = process.env.BMW_FIXTURE_LOG ?? "../../build.log";
const file = Bun.file(log);
const prev = (await file.exists()) ? await file.text() : "";
await Bun.write(log, prev + basename(process.cwd()) + "\n");
