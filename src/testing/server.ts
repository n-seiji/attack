import http from "node:http";
import type { AddressInfo } from "node:net";

export interface TestServer {
  readonly origin: string;
  readonly port: number;
  readonly hits: string[];
  readonly close: () => Promise<void>;
}

export const startServer = async (
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<TestServer> => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    hits,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
};
