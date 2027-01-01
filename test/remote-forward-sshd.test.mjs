// The forward keeper against a real sshd on loopback (remote-terminal.md "Stale session").
// A server host that lost power is a frozen ssh client (SIGSTOP): its TCP stays open, so sshd keeps P.
import "./seat-env.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import net from "node:net";
import os from "node:os";
import * as path from "node:path";
import test from "node:test";

const sshd = process.env.AITERM_TEST_SSHD || ["/usr/sbin/sshd", "/usr/bin/sshd"].find(file => fs.existsSync(file));
const skip = process.platform === "win32" ? "POSIX sshd only" : sshd ? false : "no sshd here (set AITERM_TEST_SSHD)";

const freePort = () => new Promise(resolve => {
  const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (check, ms = 10_000) => {
  for (const end = Date.now() + ms; !check(); await new Promise(resolve => setTimeout(resolve, 100)))
    assert.ok(Date.now() < end, `timed out: ${check}`);
};

// Windows runners have no sshd set up: a copy of node named sshd.exe stands for the session, and the real scripts run
// under it in cmd -> PowerShell, as on a terminal whose sshd starts cmd.
test("seat forward keeper, Windows: the scripts record the session above them and end only that one", { skip: process.platform !== "win32", timeout: 120_000 }, async t => {
  const rt = await import("../dist/remote-terminal.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-sshd-")), fake = path.join(dir, "sshd.exe");
  fs.copyFileSync(process.execPath, fake);
  // The runner's PATH lacks Windows PowerShell, which a real terminal's cmd has.
  const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === "PATH") ?? "PATH";
  const env = { ...process.env, USERPROFILE: dir,
    [pathKey]: `${path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0")};${process.env[pathKey]}` };
  const sessions = [];
  t.after(() => { for (const session of sessions) session.kill(); });
  const session = async command => {
    const child = spawn(fake, ["-e", "require('node:child_process').spawn(process.argv[1], { shell: true, stdio: 'inherit' }); setInterval(() => {}, 1000)", command],
      { env, stdio: ["pipe", "pipe", "pipe"] });
    sessions.push(child);
    let out = "", err = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { err += chunk; });
    await waitFor(() => out.includes(rt.FORWARD_READY_MARK), 60_000)
      .catch(error => assert.fail(`${error.message}; exit ${child.exitCode}; stdout ${JSON.stringify(out)}; stderr ${JSON.stringify(err.slice(-2000))}`));
    return child;
  };
  const end = () => spawnSync(rt.endStaleSessionCommand("cmd", "sshd-test"), { shell: true, env, encoding: "utf8", timeout: 60_000 }).stdout;

  const old = await session(rt.keeperCommand("cmd", "sshd-test"));
  assert.equal(Number(fs.readFileSync(path.join(dir, ".aiterm", "forward-sshd-test"), "utf8").split(" ")[0]), old.pid);
  const other = await session(rt.keeperCommand("cmd", "other-id"));
  assert.ok(end().includes(rt.FORWARD_ENDED_MARK));
  await waitFor(() => old.exitCode !== null);
  assert.equal(other.exitCode, null, "the other session stays");
  assert.ok(!end().includes(rt.FORWARD_ENDED_MARK), "a record whose process is gone ends nothing");
});

test("seat forward keeper: a frozen client's sshd session is ended and the same P is taken back; another session stays", { skip, timeout: 120_000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aiterm-sshd-")), home = path.join(dir, "home"), state = path.join(dir, "state");
  fs.mkdirSync(home); fs.mkdirSync(state);
  const keygen = file => assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(dir, file)]).status, 0);
  keygen("host"); keygen("key");
  fs.copyFileSync(path.join(dir, "key.pub"), path.join(dir, "authorized"));
  const port = await freePort(), known = path.join(dir, "known_hosts"), log = path.join(dir, "sshd.log");
  fs.writeFileSync(known, `[127.0.0.1]:${port} ${fs.readFileSync(path.join(dir, "host.pub"), "utf8")}`);
  // SetEnv HOME keeps the record out of the real home.
  fs.writeFileSync(path.join(dir, "sshd_config"), [`Port ${port}`, "ListenAddress 127.0.0.1", `HostKey ${dir}/host`,
    `AuthorizedKeysFile ${dir}/authorized`, "StrictModes no", "UsePAM no", `PidFile ${dir}/sshd.pid`, `SetEnv HOME=${home}`, ""].join("\n"));
  const server = spawn(sshd, ["-D", "-f", path.join(dir, "sshd_config"), "-E", log], { stdio: "ignore" });
  const started = [server.pid];
  t.after(() => {
    for (const name of fs.readdirSync(state, { recursive: true }).map(String).filter(name => name.endsWith(".lock"))) {
      try { started.push(JSON.parse(fs.readFileSync(path.join(state, name), "utf8")).pid); } catch { /* gone */ }
    }
    for (const pid of started) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await waitFor(() => fs.existsSync(path.join(dir, "sshd.pid")));

  const user = os.userInfo().username;
  const other = spawn("ssh", ["-F", "/dev/null", "-T", "-o", "BatchMode=yes", "-o", `UserKnownHostsFile=${known}`, "-o", "IdentitiesOnly=yes",
    "-i", path.join(dir, "key"), "-p", String(port), `${user}@127.0.0.1`, "echo up; exec cat >/dev/null"], { stdio: ["pipe", "pipe", "ignore"] });
  started.push(other.pid);
  await new Promise(resolve => other.stdout.once("data", resolve));

  const input = { id: "sshd-test", to: { host: "127.0.0.1", port: 9 },
    remote: { host: "127.0.0.1", user, port, ssh: { known_hosts_file: known, identity_file: path.join(dir, "key") } } };
  const ensure = () => {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", `
      const rt = await import(${JSON.stringify(new URL("../dist/remote-terminal.js", import.meta.url).href)});
      console.log(JSON.stringify(await rt.ensureForward(${JSON.stringify(input)}, 60000)));
      process.exit(0);`], { encoding: "utf8", env: { ...process.env, HOME: home, AITERM_STATE_BASE: state }, timeout: 70_000 });
    assert.equal(run.status, 0, `${run.stderr}\n${fs.readFileSync(log, "utf8")}`);
    return JSON.parse(run.stdout.trim().split("\n").pop());
  };
  const recorded = () => Number(fs.readFileSync(path.join(home, ".aiterm", "forward-sshd-test"), "utf8").split(" ")[0]);

  const first = ensure(), oldSession = recorded();
  const lock = fs.readdirSync(state, { recursive: true }).map(String).find(name => name.endsWith("terminal-forward-sshd-test.lock"));
  const keeper = JSON.parse(fs.readFileSync(path.join(state, lock), "utf8")).pid;
  const clients = spawnSync("pgrep", ["-P", String(keeper)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).map(Number);
  assert.equal(clients.length, 1, "the keeper holds one ssh");
  started.push(clients[0], oldSession);
  process.kill(clients[0], "SIGSTOP");
  process.kill(keeper, "SIGKILL");
  assert.ok(alive(oldSession), "sshd keeps the frozen client's session");

  const second = ensure();
  assert.equal(second.port, first.port, "the same port");
  assert.notEqual(recorded(), oldSession);
  await waitFor(() => !alive(oldSession));
  assert.ok(alive(other.pid) && other.exitCode === null, "the other session stays");
});
