// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

const page = await readFile(new URL("./index.html", import.meta.url));
const port = Number(process.env.PORT || 4175);

createServer((request, response) => {
  if (request.url === "/" || request.url === "/index.html") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(page);
    return;
  }
  response.writeHead(404).end();
}).listen(port, "127.0.0.1");
