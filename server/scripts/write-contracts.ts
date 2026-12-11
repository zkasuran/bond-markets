import { mkdir, writeFile } from "node:fs/promises";
import { captureMarketContract, createMarketContractApp, marketContracts } from "../test/helpers/market-contracts.js";

const directory = new URL("../test/contracts/", import.meta.url);
const app = await createMarketContractApp();
try {
  const contracts = await Promise.all(Object.entries(marketContracts).map(async ([name, url]) => {
    return { name, body: await captureMarketContract(app, url) };
  }));
  await mkdir(directory, { recursive: true });
  for (const { name, body } of contracts) {
    await writeFile(new URL(`${name}.json`, directory), `${JSON.stringify(body, null, 2)}\n`);
  }
} finally {
  await app.close();
}
