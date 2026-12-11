import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureCallContracts } from "../test/helpers/call-contracts.js";
import { captureMarketContract, createMarketContractApp, marketContracts } from "../test/helpers/market-contracts.js";

const directory = new URL("../test/contracts/", import.meta.url);
const contracts = await Promise.all(Object.entries(marketContracts).map(async ([name, url]) => {
  const app = await createMarketContractApp();
  try {
    return { name, body: await captureMarketContract(app, url) };
  } finally {
    await app.close();
  }
}));
const dataDir = await mkdtemp(join(tmpdir(), "bond-call-contracts-"));
try {
  for (const [name, body] of Object.entries(await captureCallContracts(dataDir))) contracts.push({ name, body });
} finally {
  await rm(dataDir, { recursive: true, force: true });
}
await mkdir(directory, { recursive: true });
for (const { name, body } of contracts) {
  await writeFile(new URL(`${name}.json`, directory), `${JSON.stringify(body, null, 2)}\n`);
}
