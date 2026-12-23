import { readFileSync } from "node:fs";
import { simulate } from "./peak";

const { trial, stations } = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(simulate(trial, stations)));
