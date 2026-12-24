// Prints the list of a built console's files that sign-console-bundle.mjs signs.
//
//   node scripts/list-console-files.mjs <dist>
import { consoleFiles } from "./console-bundle-files.mjs";
import { formatFileList } from "./console-file-list.mjs";

const [dist, ...rest] = process.argv.slice(2);
if (!dist || rest.length) throw new Error("usage: list-console-files.mjs <dist>");
console.log(formatFileList(consoleFiles(dist)));
