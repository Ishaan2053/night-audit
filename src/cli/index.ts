#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { main } from "./main.ts";

process.exitCode = await main(process.argv.slice(2), {
  out: (line) => {
    console.log(line);
  },
  err: (line) => {
    console.error(line);
  },
});
