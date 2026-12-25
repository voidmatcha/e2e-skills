// A small payroll app for the README demo. Everything in it is made up.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const sessions = new Map();
const css = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#efece4;font:16px/1.5 system-ui,sans-serif;color:#1d1c1a}
main{width:400px;min-height:380px;padding:32px;border-radius:16px;background:#fff;box-shadow:0 12px 40px #1d1c1a1a}h1{margin:0 0 20px;font-size:24px}
.brand{margin:0 0 24px;color:#1d1c1a;font-weight:700}label{display:block;margin:0 0 14px;font-size:14px}input{display:block;width:100%;margin-top:4px;padding:10px;border:1px solid #cfcabf;border-radius:8px;font:inherit}
button{width:100%;margin-top:8px;padding:12px;border:0;border-radius:8px;background:#1d1c1a;color:#fff;font:inherit;font-weight:600;cursor:pointer}dl{margin:0 0 20px}dl div{display:flex;justify-content:space-between;padding:10px 0;border-top:1px solid #ebe7de}dt{color:#6f6a60}dd{margin:0;font-weight:600}
.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}.notice{margin:0 0 20px;padding:10px 12px;border-radius:8px;background:#e8efe6;color:#2b5a3f}`;

const page = (title, body) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><style>${css}</style><main><p class="brand">Paylane</p>${body}</main></html>`;

const loginPage = notice =>
  page("Sign in", `${notice ? `<p class="notice" role="status">${notice}</p>` : ""}<h1>Sign in</h1>
<form method="post" action="/login"><div class="fields"><label>Email<input name="email" type="email" required></label>
<label>Password<input name="password" type="password" required></label></div><button>Sign in</button></form>`);

const payslipPage = user =>
  page("Payslip", `<h1>December payslip</h1><dl><div><dt>Employee</dt><dd>${user.name}</dd></div>
<div><dt>Net pay</dt><dd>$4,820.00</dd></div><div><dt>Paid to</dt><dd>Account ending 4417</dd></div></dl>
<form method="post" action="/logout"><button>Log out</button></form>`);

const readForm = async request => {
  let body = "";
  for await (const chunk of request) body += chunk;
  return new URLSearchParams(body);
};

createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, "http://localhost");
  const sessionId = /(?:^|; )session=(\w+)/.exec(request.headers.cookie ?? "")?.[1];
  const html = (status, body) => response.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
  const redirect = (location, cookie) => response.writeHead(303, { location, "set-cookie": cookie }).end();

  if (request.method === "POST" && pathname === "/login") {
    const form = await readForm(request);
    if (form.get("email") !== "mina@example.com" || form.get("password") !== "demo-password") {
      return html(401, loginPage("Wrong email or password."));
    }
    const id = randomBytes(16).toString("hex");
    sessions.set(id, { name: "Mina Park" });
    return redirect("/payslip", `session=${id}; HttpOnly; SameSite=Lax; Path=/`);
  }

  if (request.method === "POST" && pathname === "/logout") {
    return redirect("/login?signed-out=1", "session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
  }

  if (pathname === "/payslip") {
    const user = sessions.get(sessionId);
    return user ? html(200, payslipPage(user)) : html(401, loginPage("Please sign in."));
  }

  html(200, loginPage(searchParams.has("signed-out") ? "You are logged out." : ""));
}).listen(Number(process.env.PORT ?? 4174), "127.0.0.1");
