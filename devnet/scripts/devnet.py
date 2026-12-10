"""Run the generated scaffold tests on one disposable ARM64 Yaci cluster."""

import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from urllib.request import ProxyHandler, build_opener


DEVNET = Path(__file__).resolve().parents[1]
SERVICE = "yaci-cli"
HTTP = build_opener(ProxyHandler({}))
ANSI = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")


def compose_output(compose, *args, timeout=25):
    return subprocess.check_output(
        [*compose, *args], timeout=timeout, text=True, stderr=subprocess.PIPE,
    ).strip()


def devnet_host(compose):
    # Linux can reach its own internal bridge directly without published ports.
    container = compose_output(compose, "ps", "--quiet", SERVICE)
    networks = json.loads(compose_output(
        ["docker"], "inspect", "--format", "{{json .NetworkSettings.Networks}}", container,
    ))
    endpoint, = networks.values()
    return str(ipaddress.IPv4Address(endpoint["IPAddress"]))


def drain_terminal(fd, prompt, diagnostics):
    window = b""
    while True:
        try:
            data = os.read(fd, 4096)
        except OSError:
            return
        if not data:
            return
        if not prompt.is_set():
            window = (window + data)[-8192:]
            plain = ANSI.sub(b"", window)
            if re.search(rb"yaci-cli:\s*>", plain):
                prompt.set()
            for message in (b"not a TTY", b"/dev/tty", b"permission denied"):
                if message.lower() in plain.lower():
                    diagnostics.add(message.decode())


def start_cluster(cli):
    prompt = threading.Event()
    diagnostics = set()
    threading.Thread(target=drain_terminal, args=(cli.stdout.fileno(), prompt, diagnostics), daemon=True).start()
    end = time.monotonic() + 40
    while not prompt.wait(1):
        if cli.poll() is not None or time.monotonic() >= end:
            details = ", ".join(sorted(diagnostics))
            raise RuntimeError(f"Yaci CLI prompt unavailable (exit {cli.poll()}, diagnostics: {details or 'none'})")
    cli.stdin.write(b"create-node -o --start\n")
    cli.stdin.flush()


def get_json(url):
    with HTTP.open(url, timeout=3) as response:
        return json.load(response)


def await_readiness(compose, cli, indexer, admin):
    first_height = None
    end = time.monotonic() + 150
    while time.monotonic() < end and cli.poll() is None:
        try:
            tip = json.loads(compose_output(
                compose, "exec", "-T", SERVICE, "cardano-cli", "query", "tip",
                "--socket-path", "/clusters/nodes/default/node/node.sock",
                "--testnet-magic", "42", timeout=5,
            ))
            block = get_json(indexer + "blocks/latest")
            admin_tip = get_json(admin + "/local-cluster/api/admin/devnet/tip")
            height, indexed = tip["block"], block["height"]
            if isinstance(height, int) and isinstance(indexed, int) and admin_tip.get("tips"):
                if first_height is None:
                    first_height = height
                elif height > first_height and indexed >= first_height:
                    print(f"Yaci ready: node block {first_height} to {height}, indexed block {indexed}, slot {tip['slot']}, magic 42.", flush=True)
                    return
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            pass
        time.sleep(2)
    raise RuntimeError("Yaci node, indexer, and admin API failed the chain progression check")


def run(mode):
    # The run owns its name, config copies, ports and volume. CLI output stays
    # on the private PTY since bootstrap may print generated wallet material.
    with tempfile.TemporaryDirectory(prefix="gauchobond-yaci-") as temp:
        config = Path(temp) / "config"
        shutil.copytree(DEVNET / "config", config)
        compose = [
            "docker", "compose", "--env-file", "/dev/null", "--project-name",
            Path(temp).name.replace("_", "-"), "--file", str(DEVNET / "compose.yaml"),
        ]
        os.environ["YACI_CONFIG_DIR"] = str(config)
        cli = None
        try:
            subprocess.run([*compose, "up", "--detach", "--no-build", "--pull", "never"], check=True, timeout=40)
            host = devnet_host(compose)
            indexer = f"http://{host}:8080/api/v1/"
            admin = f"http://{host}:10000"
            architecture = compose_output(compose, "exec", "-T", SERVICE, "uname", "-m")
            if architecture != "aarch64":
                raise RuntimeError(f"Expected native ARM64 Yaci, got {architecture}")
            # JLine's rich terminal waits for cursor reports a headless PTY cannot send.
            launcher = shlex.join([*compose, "exec", "--env", "TERM=dumb", SERVICE, "/app/yaci-cli.sh"])
            cli = subprocess.Popen(
                ["script", "--quiet", "--flush", "--return", "--command", launcher, "/dev/null"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                env={**os.environ, "TERM": "dumb"},
            )
            start_cluster(cli)
            await_readiness(compose, cli, indexer, admin)
            if mode == "dev":
                print(f"INDEXER_URL={indexer}\nYACI_ADMIN_URL={admin}", flush=True)
                print("Press Ctrl-C to stop this devnet.", flush=True)
                raise RuntimeError(f"Yaci CLI stopped (exit {cli.wait()})")
            env = {
                **os.environ,
                "INDEXER_URL": indexer,
                "YACI_ADMIN_URL": admin,
                "CARDANO_INIT_REQUIRE_DEVNET": "1",
                "NO_PROXY": ",".join(filter(None, (os.environ.get("NO_PROXY"), host))),
                "no_proxy": ",".join(filter(None, (os.environ.get("no_proxy"), host))),
            }
            if mode in ("demo", "test-demo", "test-browser"):
                run_web_demo(env, mode)
                return
            subprocess.run(["node", "integration.test.mjs"], cwd=DEVNET, env=env, check=True, timeout=75)
            subprocess.run(
                ["just", "test-integration"], cwd=DEVNET.parent / "off-chain", env=env, check=True, timeout=620,
            )
            if mode == "test-all":
                run_web_demo(env, "test-demo")
        finally:
            try:
                subprocess.run([*compose, "down", "--volumes", "--timeout", "10"], check=True, timeout=35)
            finally:
                if cli is not None and cli.poll() is None:
                    cli.terminate()
                    try:
                        cli.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        cli.kill()
                        cli.wait()
                if cli is not None:
                    cli.stdin.close()
                    cli.stdout.close()


def run_web_demo(env, mode):
    cmd = ["node_modules/.bin/tsx", "scripts/local-demo.ts"]
    if mode == "test-demo":
        cmd.append("--test")
    elif mode == "test-browser":
        cmd.append("--browser-test")
    process = subprocess.Popen(cmd, cwd=DEVNET.parent / "off-chain", env={**env, "GAUCHOBOND_LOCAL_DEMO": "1"}, start_new_session=True)
    try:
        if process.wait(timeout=340 if mode == "test-browser" else 260 if mode == "test-demo" else None):
            raise subprocess.CalledProcessError(process.returncode, cmd)
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()


def terminate(_number, _frame):
    raise KeyboardInterrupt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("test", "test-all", "dev", "demo", "test-demo", "test-browser"))
    signal.signal(signal.SIGTERM, terminate)
    try:
        run(parser.parse_args().mode)
    except KeyboardInterrupt:
        raise SystemExit(130)
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error))
