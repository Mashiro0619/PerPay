import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { inspectComposeContract, replaceComposeImage } from "../scripts/compose-contract.mjs";
import { renderReleaseCompose } from "../scripts/render-release-compose.mjs";
import { releasePolicy } from "../scripts/release-policy.mjs";
import {
  queryGhcrManifestDigest,
  queryGhcrVersionTag,
} from "../scripts/registry-manifest-status.mjs";

const validCompose = readFileSync(new URL("../docker-compose.yml", import.meta.url), "utf8");
const releaseWorkflowText = readFileSync(
  new URL("../.github/workflows/release.yml", import.meta.url),
  "utf8",
);
const validationWorkflowText = readFileSync(
  new URL("../.github/workflows/container-validation.yml", import.meta.url),
  "utf8",
);
const ciWorkflowText = readFileSync(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);
const dockerfileText = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
const noticeText = readFileSync(new URL("../NOTICE", import.meta.url), "utf8");
const checkVersionText = readFileSync(
  new URL("../scripts/check-version.mjs", import.meta.url),
  "utf8",
);

test("Compose contract accepts the default services and profile-gated maintenance topology", () => {
  const contract = inspectComposeContract(validCompose);
  assert.equal(contract.image, "ghcr.io/mashiro0619/perpay:latest");

  const digest = `sha256:${"a".repeat(64)}`;
  const rendered = replaceComposeImage(validCompose, `${contract.image}@${digest}`);
  const renderedContract = inspectComposeContract(rendered);
  assert.equal(renderedContract.image, `${contract.image}@${digest}`);
  assert.deepEqual(Object.values(parse(rendered).services).map(service => service.image),
    Array(3).fill(`${contract.image}@${digest}`));

  const parsed = parse(validCompose);
  assert.equal(parsed.services.app.environment.PERPAY_PUBLIC_URL, "https://pay.example.com");
  assert.equal(parsed.services.app.environment.PERPAY_SECRETS_DIR, "/run/perpay-secrets");
  assert.equal(parsed.services.app.environment.PERPAY_SETUP_TOKEN_ENABLED, "true");
  assert.equal(parsed.services.app.environment.PERPAY_BACKUP_INTERVAL_SECONDS, undefined);
  assert.equal(parsed.services.backup.environment.PERPAY_BACKUP_INTERVAL_SECONDS, undefined);
  assert.equal(parsed.services.backup.environment.PERPAY_SETUP_TOKEN_ENABLED, undefined);
  assert.equal(parsed.services.maintenance.environment.PERPAY_SETUP_TOKEN_ENABLED, undefined);
  assert.equal(parsed.services.backup.healthcheck.interval, "5m");
  assert.deepEqual(parsed.services.backup.healthcheck.test, ["CMD", "node", "dist/backup/runner.js", "probe"]);
  assert.equal(parsed.services.backup.healthcheck.timeout, "10s");
  assert.deepEqual(parsed.services.app.volumes, [
    "perpay-data:/data",
    "perpay-backups:/backups",
    "perpay-secrets:/run/perpay-secrets",
  ]);
  assert.deepEqual(parsed.services.backup.volumes, [
    "perpay-data:/data:ro",
    "perpay-backups:/backups",
  ]);
  assert.deepEqual(parsed.services.maintenance.profiles, ["maintenance"]);
  assert.deepEqual(parsed.services.maintenance.volumes, [
    "perpay-data:/data",
    "perpay-backups:/backups",
    "perpay-secrets:/run/perpay-secrets:ro",
  ]);
});

test("release keeps the annotated tag and only retries its original commit from a workflow repair", {
  skip: process.platform === "win32" && !process.env.PERPAY_TEST_BASH,
}, () => {
  const workflow = parse(releaseWorkflowText);
  const steps = workflow.jobs.verify.steps;
  assert.equal(steps[0].with.ref, "${{ github.sha }}");
  assert.equal(steps[0].with["fetch-depth"], 0);
  assert.equal(workflow.on.workflow_dispatch.inputs.tag_object.required, true);
  const select = steps.find(step => step.id === "target");
  assert.equal(select.env.EXPECTED_TAG_OBJECT, "${{ inputs.tag_object }}");
  assert.equal(steps.find(step => step.id === "release").env.RELEASE_TAG, "${{ steps.target.outputs.tag }}");
  assert.equal(workflow.jobs.publish.env.RELEASE_TAG, "v${{ needs.verify.outputs.version }}");

  const cwd = mkdtempSync(join(tmpdir(), "perpay-release-tag-"));
  const env = { ...process.env, GITHUB_OUTPUT: ".git/outputs" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid",
      "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd, env, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const run = (event, ref, expected = "") => spawnSync(process.env.PERPAY_TEST_BASH ?? "bash",
    ["--noprofile", "--norc", "-c", select.run], { cwd, encoding: "utf8", env: {
      ...env, GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_REF_NAME: ref.split("/").at(-1),
      EXPECTED_TAG_OBJECT: expected,
    } });
  try {
    git("init", "-b", "main");
    writeFileSync(join(cwd, "package.json"), '{"version":"1.2.0"}\n');
    git("add", "package.json");
    git("commit", "-m", "release");
    git("tag", "-a", "v1.2.0", "-m", "original release");
    const tag = git("rev-parse", "refs/tags/v1.2.0");
    const commit = git("rev-parse", "HEAD");
    assert.notEqual(tag, commit);
    const push = run("push", "refs/tags/v1.2.0");
    assert.equal(push.status, 0, push.stderr);
    assert.equal(git("rev-parse", "refs/tags/v1.2.0"), tag);

    mkdirSync(join(cwd, ".github", "workflows"), { recursive: true });
    writeFileSync(join(cwd, ".github", "workflows", "release.yml"), releaseWorkflowText);
    git("add", ".github/workflows/release.yml");
    git("commit", "-m", "workflow repair");
    assert.notEqual(run("push", "refs/tags/v1.2.0").status, 0);
    assert.notEqual(run("workflow_dispatch", "refs/heads/dev", tag).status, 0);
    assert.notEqual(run("workflow_dispatch", "refs/heads/main", commit).status, 0);
    const retry = run("workflow_dispatch", "refs/heads/main", tag);
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(git("rev-parse", "HEAD"), commit);
    assert.deepEqual(readFileSync(join(cwd, ".git", "outputs"), "utf8").trim().split(/\r?\n/),
      ["tag=v1.2.0", "tag=v1.2.0"]);
    git("switch", "main");
    writeFileSync(join(cwd, "app.js"), "changed\n");
    git("add", "app.js");
    git("commit", "-m", "application changed");
    assert.notEqual(run("workflow_dispatch", "refs/heads/main", tag).status, 0);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test("Compose keeps every service on the shared image when changing a tag or digest", () => {
  for (const image of ["ghcr.io/mashiro0619/perpay:1.0.0-rc.2", "ghcr.io/mashiro0619/perpay:latest"]) {
    const rendered = replaceComposeImage(validCompose, image);
    const parsed = parse(rendered);
    assert.equal(parsed["x-perpay-image"], image);
    assert.deepEqual([parsed.services.app.image, parsed.services.backup.image, parsed.services.maintenance.image], [image, image, image]);
  }
  for (const service of ["app", "backup", "maintenance"]) {
    const contract = inspectComposeContract(validCompose);
    contract.document.setIn(["services", service, "image"], "ghcr.io/mashiro0619/perpay:0.3.2");
    assert.throws(() => inspectComposeContract(contract.document.toString()), /must reference the perpay-image anchor/);
  }
});

test("Compose contract rejects duplicate keys, unexpected services, and renamed projects", () => {
  assert.throws(
    () => inspectComposeContract(`${validCompose}\nservices:\n  app: {}\n`),
    /duplicate|unique|exactly the app, backup, and maintenance services/u,
  );
  assert.throws(
    () => inspectComposeContract(validCompose.replace("  app:\n", "  worker:\n")),
    /exactly the app, backup, and maintenance services/u,
  );
  assert.throws(
    () => inspectComposeContract(validCompose.replace("name: perpay", "name: perpay-prod")),
    /project name must retain the official template value/u,
  );
});

test("Compose release template rejects locally filled configuration", () => {
  for (const [placeholder, configured] of [
    ["https://pay.example.com", "https://pay.example.test"],
    ['&perpay-setup-token-enabled "true"', '&perpay-setup-token-enabled "false"'],
  ]) {
    assert.throws(
      () => inspectComposeContract(validCompose.replace(placeholder, configured)),
      /must retain its anchored template value/u,
    );
  }
});

test("Compose exposes the initialization-token option as a string anchor and preserves the enabled release default", () => {
  const disabled = validCompose.replace('&perpay-setup-token-enabled "true"', '&perpay-setup-token-enabled "false"');
  assert.equal(parse(disabled).services.app.environment.PERPAY_SETUP_TOKEN_ENABLED, "false");
  assert.equal(parse(renderReleaseCompose(validCompose, "1.0.0-alpha.3")).services.app.environment.PERPAY_SETUP_TOKEN_ENABLED, "true");
  assert.throws(() => inspectComposeContract(validCompose.replace('PERPAY_SETUP_TOKEN_ENABLED: *perpay-setup-token-enabled', 'PERPAY_SETUP_TOKEN_ENABLED: "true"')), /must reference the perpay-setup-token-enabled anchor/u);
  assert.throws(() => inspectComposeContract(validCompose.replace('&perpay-setup-token-enabled "true"', '&perpay-setup-token-enabled true')), /must retain its anchored template value/u);
});

test("Compose keeps backup policy out of service environments", () => {
  assert.doesNotMatch(validCompose, /PERPAY_BACKUP_INTERVAL_SECONDS|PERPAY_BACKUP_KEEP_COUNT/u);
  assert.doesNotMatch(validCompose, /PERPAY_MASTER_KEY/u);
});

test("Compose contract rejects privilege and volume-boundary escapes", () => {
  for (const fragment of [
    "    privileged: true\n",
    "    build: .\n",
    "    command: [node]\n",
    "    cap_add: [SYS_ADMIN]\n",
    "    network_mode: host\n",
    "    env_file: /tmp/host-secrets\n",
  ]) {
    assert.throws(() => inspectComposeContract(
      validCompose.replace("    image:", `${fragment}    image:`),
    ));
  }
  for (const mutated of [
    validCompose.replace("perpay-data:/data", "/:/data"),
    validCompose.replace("perpay-backups:/backups", "perpay-backups:/backups:ro"),
    validCompose.replace("perpay-data:/data:ro", "perpay-data:/data"),
    validCompose.replace("  perpay-backups:\n", "  external-backups: {}\n"),
    validCompose.replace('    user: "1000:1000"', '    user: "0:0"'),
    validCompose.replace("    read_only: true", "    read_only: false"),
    validCompose.replace("      - ALL", "      - NET_RAW"),
    validCompose.replace("perpay-secrets:/run/perpay-secrets", "perpay-secrets:/run/other"),
  ]) {
    assert.throws(() => inspectComposeContract(mutated));
  }
  assert.throws(() => inspectComposeContract(validCompose.replace(
    "  backup:\n",
    "  backup:\n    privileged: true\n",
  )));
});

test("render-release-compose follows the package version channel without changing the root template", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "perpay-release-compose-"));
  try {
    const output = join(outputDirectory, "docker-compose.yml");
    const result = spawnSync(process.execPath, [
      "scripts/render-release-compose.mjs",
      output,
    ], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const rendered = readFileSync(output, "utf8");
    const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
    assert.equal(rendered, renderReleaseCompose(validCompose, version));
    assert.equal(inspectComposeContract(rendered).image, "ghcr.io/mashiro0619/perpay:" + releasePolicy(version).composeImageTag);
    assert.doesNotMatch(rendered, /perpay:latest@sha256:/u);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("the application image contains only the pinned Node runtime and application", () => {
  assert.match(
    dockerfileText,
    /node:24\.22\.1-alpine3\.24@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53/u,
  );
  assert.doesNotMatch(dockerfileText, /GO_IMAGE|RESTIC|golang|--from=restic|third_party/iu);
  assert.match(dockerfileText, /org\.opencontainers\.image\.licenses="MIT"/u);
  assert.match(dockerfileText, /mkdir -p \/data \/backups/u);
  assert.match(dockerfileText, /apk upgrade --no-cache/u);
  assert.match(dockerfileText, /VOLUME \["\/data", "\/backups", "\/run\/perpay-secrets"\]/u);
  assert.match(dockerfileText, /http:\/\/127\.0\.0\.1:6190\/healthz/u);
  assert.doesNotMatch(dockerfileText, /\/readyz/u);
  assert.doesNotMatch(noticeText, /restic|Go toolchain|golang/iu);
  assert.equal(existsSync(new URL("../third_party/restic/LICENSE", import.meta.url)), false);
});

test("the copied Bash upgrade preserves the active project and does not stop services on a failed preflight", {
  skip: process.platform === "win32" && !process.env.PERPAY_TEST_BASH,
}, () => {
  const script = readFileSync(new URL("../web/src/lib/compose-upgrade.sh", import.meta.url), "utf8")
    .replace("__PERPAY_VERSION__", "1.2.0");
  const target = "ghcr.io/mashiro0619/perpay:1.2.0";
  const docker = `
    docker() {
      echo "$*" >> actions
      case "$*" in
        "inspect "*config_files*) realpath "$COMPOSE_FILE" ;;
        "inspect "*project*) echo "$COMPOSE_PROJECT_NAME" ;;
        "inspect "*) echo ghcr.io/mashiro0619/perpay:latest ;;
        "image inspect "*) echo 1.2.0 ;;
        *" ps --status running -q app") echo test-app ;;
        "compose -p shop "*' config --images '*)
          printf '%s\\n' "$target" "$target" "$target"
          if [ "$scenario" = inconsistent ]; then echo other-image; fi ;;
        "compose -p shop "*' pull '*)
          if [ "$scenario" = offline ]; then return 1; fi ;;
        "compose -p shop "*' stop app backup'|"compose -p shop "*' up '*|"compose -p shop "*' ps') ;;
        *) return 2 ;;
      esac
    }
  `;
  for (const scenario of ["wrong-anchor", "inconsistent", "offline", "success"]) {
    const cwd = mkdtempSync(join(tmpdir(), "perpay-upgrade-"));
    try {
      const path = join(cwd, "shop.yml");
      const original = scenario === "wrong-anchor" ? validCompose.replace("x-perpay-image:", "x-custom:") : validCompose;
      writeFileSync(path, original);
      const result = spawnSync(process.env.PERPAY_TEST_BASH ?? "bash", ["--noprofile", "--norc", "-c", docker + script], {
        cwd, encoding: "utf8", windowsHide: true, input: "1.2.0\n",
        env: { ...process.env, COMPOSE_PROJECT_NAME: "shop", COMPOSE_FILE: "shop.yml", target, scenario },
      });
      const actions = readFileSync(join(cwd, "actions"), "utf8");
      if (scenario === "success") {
        assert.equal(result.status, 0, result.stderr);
        assert.match(actions, /pull app backup maintenance[\s\S]+stop app backup[\s\S]+up -d --pull never/u);
        assert.equal(inspectComposeContract(readFileSync(path, "utf8")).image, target);
        const previous = readdirSync(cwd).find(file => file.startsWith("shop.yml.previous."));
        assert.ok(previous);
        assert.equal(readFileSync(join(cwd, previous), "utf8"), original);
      } else {
        assert.notEqual(result.status, 0);
        assert.equal(actions.includes(" pull "), scenario === "offline");
        assert.doesNotMatch(actions, / stop | up /u);
        assert.equal(readFileSync(path, "utf8"), original);
      }
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  }
});

test("release builds, scans, verifies, and publishes fixed and latest images", () => {
  const workflow = parse(releaseWorkflowText);
  assert.deepEqual(Object.keys(workflow.jobs), ["verify", "ui", "images", "qualify", "publish"]);
  assert.deepEqual(workflow.jobs.images.needs, ["verify", "ui"]);
  assert.deepEqual(workflow.jobs.qualify.needs, ["verify", "images"]);
  assert.deepEqual(workflow.jobs.publish.needs, ["verify", "images", "qualify"]);
  assert.deepEqual(workflow.jobs.qualify.strategy.matrix.include, [
    { runner: "ubuntu-24.04", arch: "amd64" }, { runner: "ubuntu-24.04-arm", arch: "arm64" },
  ]);
  const native = workflow.jobs.qualify.steps.find(step => step.env?.CANDIDATE_IMAGE);
  assert.equal(native.env.CANDIDATE_IMAGE, "${{ env.IMAGE_NAME }}@${{ needs.images.outputs[matrix.arch] }}");
  assert.ok(native.run.includes("for baseline in 1.2.0 1.2.1; do"));
  assert.ok(native.run.includes('docker pull "${IMAGE_NAME}:$baseline"'));
  assert.ok(native.run.includes('run-linux-validation.mjs --phase=upgrade'));
  assert.ok(native.run.includes('--baseline-image="${IMAGE_NAME}:$baseline" --baseline-version="$baseline"'));
  assert.ok(native.run.includes('--baseline-image="${IMAGE_NAME}:1.2.0" --baseline-version=1.2.0'));
  assert.ok(native.run.includes('run-linux-validation.mjs --phase=storage'));
  assert.ok(native.run.replaceAll("\\\n", " ").replace(/\s+/gu, " ")
    .includes('run-linux-validation.mjs --phase=recovery --candidate-image="$CANDIDATE_IMAGE"'));
  assert.equal(native["continue-on-error"], undefined);
  assert.equal(workflow.jobs.qualify["continue-on-error"], undefined);
  assert.equal(workflow.jobs.publish.if, undefined, "publication requires every dependency to pass");
  const ui = workflow.jobs.ui;
  assert.equal(ui.needs, "verify");
  assert.equal(ui["timeout-minutes"], 35);
  assert.equal(ui.strategy["fail-fast"], false);
  assert.deepEqual(ui.strategy.matrix.shard, [1, 2, 3]);
  assert.equal(ui.steps.find(step => step.uses?.startsWith("actions/checkout@"))?.with.ref,
    "${{ needs.verify.outputs.release_commit }}", "browser checks use the same verified commit as publication");
  assert.ok(ui.steps.some(step => step.run === "npm run build"));
  const browserChecks = ui.steps.find(step => step.run?.startsWith("npm run test:ui"));
  assert.equal(browserChecks?.run, "npm run test:ui -- --project core --workers=2 --shard=${{ matrix.shard }}/3");
  assert.equal(browserChecks?.["continue-on-error"], undefined);
  assert.equal(ui["continue-on-error"], undefined);
  assert.equal(workflow.jobs.verify["timeout-minutes"], 30);
  assert.equal(workflow.jobs.publish["timeout-minutes"], 60);
  assert.equal(workflow.permissions.contents, "read");
  assert.deepEqual(workflow.jobs.publish.permissions, {
    contents: "write",
    packages: "write",
  });
  assert.equal(workflow.concurrency.group, "release");
  assert.equal(workflow.jobs.publish.environment, undefined);

  const verifySteps = workflow.jobs.verify.steps;
  assert.ok(verifySteps.some((step) => step.name === "Verify version and release commit"));
  const gates = verifySteps.find((step) => step.name === "Run release checks");
  assert.match(gates?.run ?? "", /npm run api:check/u);
  assert.match(gates?.run ?? "", /npm run typecheck/u);
  assert.match(gates?.run ?? "", /npm test/u);
  assert.match(gates?.run ?? "", /npm run build/u);
  assert.match(gates?.run ?? "", /npm audit --audit-level=high/u);

  const publishSteps = workflow.jobs.publish.steps;
  const imageSteps = workflow.jobs.images.steps;
  const builds = imageSteps.filter((step) => step.uses?.includes("docker/build-push-action@"));
  assert.equal(builds.length, 2);
  assert.deepEqual(builds.map((step) => step.with.platforms).sort(), [
    "linux/amd64",
    "linux/arm64",
  ]);
  for (const build of builds) {
    assert.equal(build.with.push, true);
    assert.equal(build.with["no-cache-filters"], "runtime");
    assert.match(build.with.outputs, /push-by-digest=true/u);
    assert.equal(build.with.provenance, false);
  }

  const scans = imageSteps.filter((step) => step.uses?.includes("aquasecurity/trivy-action@"));
  assert.equal(scans.length, 2);
  for (const scan of scans) {
    assert.equal(scan.with.version, "v0.70.0");
    assert.equal(scan.with.cache, false);
    assert.equal(scan.with.severity, "HIGH,CRITICAL");
    assert.equal(scan.with["exit-code"], 1);
  }

  const fixedImage = publishSteps.find(
    (step) => step.name === "Publish or verify the fixed version image",
  );
  assert.ok(fixedImage);
  assert.equal(fixedImage.env.RELEASE_AMD64_DIGEST, "${{ needs.images.outputs.amd64 }}");
  assert.equal(fixedImage.env.RELEASE_ARM64_DIGEST, "${{ needs.images.outputs.arm64 }}");
  assert.match(fixedImage.run, /RELEASE_TAG_OBJECT/u);
  assert.match(fixedImage.run, /registry-manifest-status\.mjs/u);
  assert.match(fixedImage.run, /both existing platform manifests are byte-identical/u);
  assert.match(fixedImage.run, /tag_state/u);
  assert.match(fixedImage.run, /docker buildx imagetools create/u);

  const buildsRun = builds.every((step) => step.if === undefined);
  assert.equal(buildsRun, true);
  assert.doesNotMatch(releaseWorkflowText, /DOCKER_CONFIG=.*imagetools inspect/u);
  assert.match(releaseWorkflowText, /--digest/u);

  const latest = publishSteps.find(
    (step) => step.name === "Promote the validated image to latest",
  );
  assert.match(latest?.run ?? "", /imagetools create/u);
  assert.match(latest?.run ?? "", /registry-manifest-status\.mjs.*latest/u);
  assert.match(latest?.run ?? "", /sort -V/u);
  assert.match(latest?.run ?? "", /Refusing to move latest backward/u);
  assert.match(latest?.run ?? "", /target version but a different digest/u);

  const render = publishSteps.find(
    (step) => step.name === "Render and validate the release Compose",
  );
  assert.match(render?.run ?? "", /render-release-compose\.mjs/u);
  assert.match(render?.run ?? "", /config --quiet/u);
  assert.match(render?.run ?? "", /npm run demo:package/u);
  assert.match(render?.run ?? "", /cp dist\/demo\.zip release-assets\/demo\.zip/u);
  assert.match(render?.run ?? "", /--profile maintenance -f .*config --images/u);

  const smoke = publishSteps.find(
    (step) => step.name === "Exercise Linux Compose, backup, restore, and persistence",
  );
  for (const required of [
    'PERPAY_PUBLIC_URL: "http://localhost:6190"',
    'PERPAY_TRUSTED_PROXY_CIDRS: ""',
    "compose up -d --wait --wait-timeout 900 app",
    "compose config --services | LC_ALL=C sort",
    "compose_with_maintenance config --services | LC_ALL=C sort",
    "compose_with_maintenance config --images",
    "http://127.0.0.1:6190/healthz",
    "value.status!=='not_ready'",
    "node dist/backup/runner.js run-once",
    "node dist/backup/runner.js list-backups",
    "node dist/backup/runner.js probe",
    "node dist/backup/runner.js health",
    "compose stop backup",
    "compose stop app",
    "compose run --rm --no-deps maintenance",
    "--confirm-replace-current-database",
    "compose down --remove-orphans",
  ]) {
    assert.equal(smoke?.run.includes(required), true, `missing release smoke command: ${required}`);
  }

  const publish = publishSteps.find((step) => step.name === "Publish the GitHub Release");
  assert.ok(smoke);
  assert.match(smoke.run, /admin_smoke initialize[\s\S]+runner\.js run-once/u);
  assert.ok(latest);
  assert.ok(publish);
  assert.equal(smoke.env.PINNED_IMAGE, "${{ env.IMAGE_NAME }}@${{ needs.images.outputs.amd64 }}");
  assert.ok(publishSteps.indexOf(render) < publishSteps.indexOf(smoke));
  assert.ok(publishSteps.indexOf(smoke) < publishSteps.indexOf(fixedImage));
  assert.ok(publishSteps.indexOf(fixedImage) < publishSteps.indexOf(latest));
  assert.ok(latest.run.includes('"${IMAGE_NAME}@${RELEASE_IMAGE_DIGEST}"'));
  assert.equal(publishSteps.indexOf(latest) < publishSteps.indexOf(publish), true);
  assert.match(publish?.run ?? "", /gh release create/u);
  assert.match(publish?.run ?? "", /release-assets\/docker-compose\.yml release-assets\/demo\.zip/u);
  assert.match(publish?.run ?? "", /docs\/releases\/\$\{RELEASE_TAG\}\.md/u);
  assert.match(publish?.run ?? "", /--title "PerPay \$RELEASE_TAG"/u);
  assert.match(publish?.run ?? "", /镜像与附件/u);
  assert.match(publish?.run ?? "", /调用示例校验值/u);
  assert.doesNotMatch(publish?.run ?? "", /First installation:|Verify the attachment|## Container image/u);
  assert.match(publish?.run ?? "", /release_flags=\(--latest\)/u);
  assert.match(publish?.run ?? "", /release_flags=\(--prerelease --latest=false\)/u);
  assert.match(publish?.run ?? "", /"\$\{release_flags\[@\]\}"/u);
  assert.equal(latest.if, "${{ needs.verify.outputs.prerelease == 'false' }}");
  assert.match(latest.run, /test "\$RELEASE_PRERELEASE" = false/u);
  assert.equal(latest.env.RELEASE_PRERELEASE, "${{ needs.verify.outputs.prerelease }}");
  assert.equal(publish.env.RELEASE_PRERELEASE, "${{ needs.verify.outputs.prerelease }}");
  assert.equal(render.env.RELEASE_COMPOSE_TAG, "${{ needs.verify.outputs.compose_image_tag }}");
  assert.equal(workflow.jobs.verify.outputs.prerelease, "${{ steps.release.outputs.prerelease }}");
  assert.match(render.run, /expected_image="\$\{IMAGE_NAME\}:\$\{RELEASE_COMPOSE_TAG\}"/u);
  assert.match(releaseWorkflowText, /\$\{IMAGE_NAME\}:latest/u);
  assert.doesNotMatch(releaseWorkflowText, /attest-build-provenance|\.sbom|bootstrap/iu);
  assert.equal(
    [...releaseWorkflowText.matchAll(/secrets\.([A-Za-z0-9_]+)/gu)].every(
      (match) => match[1] === "GITHUB_TOKEN",
    ),
    true,
  );
  assert.equal(existsSync(new URL("../.github/release-allowed-signers", import.meta.url)), false);
  assert.match(checkVersionText, /ghcr\.io\/mashiro0619\/perpay:latest/u);
  assert.doesNotMatch(checkVersionText, /image tag=.*does not match package\.json/u);
});

test("CI, release and manual container checks require a pinned Native v2 merchant before testing", () => {
  const action = "./.github/actions/native-v2-baseline";
  const { runs } = parse(readFileSync(new URL("../.github/actions/native-v2-baseline/action.yml", import.meta.url), "utf8"));
  const checkout = runs.steps.find(step => step.uses?.startsWith("actions/checkout@"));
  assert.match(checkout.with.ref, /^[a-f0-9]{40}$/);
  assert.equal(checkout.with["persist-credentials"], false);
  assert.equal(checkout.with["sparse-checkout"], "/examples/node-client/");
  const prepare = runs.steps.find(step => step.run?.includes("PERPAY_PREVIOUS_V2_DEMO="));
  assert.ok(prepare.run.includes(checkout.with.path + "/examples/node-client"));
  assert.match(prepare.run, />> "\$GITHUB_ENV"/);
  for (const [job, command] of [
    [parse(ciWorkflowText).jobs.check, "npm run check"],
    [parse(releaseWorkflowText).jobs.verify, "npm test"],
    [parse(validationWorkflowText).jobs.validate, "test/client-demo.test.mjs"],
  ]) {
    const baseline = job.steps.findIndex(step => step.uses === action);
    const check = job.steps.findIndex(step => step.run?.includes(command));
    assert.ok(baseline >= 0 && check > baseline, command);
    for (const step of [job.steps[baseline], job.steps[check]]) {
      assert.equal(step.if, undefined);
      assert.equal(step["continue-on-error"], undefined);
    }
  }
});

test("daily CI keeps bounded Linux checks and complete independent Chromium shards", () => {
  const workflow = parse(ciWorkflowText);
  assert.deepEqual(Object.keys(workflow.jobs), ["check", "ui"]);
  assert.equal(workflow.jobs.check["runs-on"], "ubuntu-24.04");
  assert.equal(workflow.jobs.check["timeout-minutes"], 20);
  const commands = workflow.jobs.check.steps.map((step) => step.run).filter(Boolean);
  assert.deepEqual(commands, [
    "npm ci --ignore-scripts",
    "npm run check",
    "npm audit --audit-level=high",
  ]);
  assert.doesNotMatch(ciWorkflowText, /windows|docker build|trivy|compose up/iu);
  assert.equal(workflow.jobs.ui.name, "UI ${{ matrix.shard }}/3");
  assert.equal(workflow.jobs.ui["runs-on"], "ubuntu-24.04");
  assert.equal(workflow.jobs.ui["timeout-minutes"], 35);
  assert.equal(workflow.jobs.ui.strategy["fail-fast"], false);
  assert.deepEqual(workflow.jobs.ui.strategy.matrix, { shard: [1, 2, 3] });
  assert.equal(workflow.jobs.ui["continue-on-error"], undefined);
  assert.deepEqual(workflow.jobs.ui.steps.map(step => step.run).filter(Boolean), [
    "npm ci --ignore-scripts", "npx playwright install --with-deps chromium", "npm run build",
    "npm run test:ui -- --project core --workers=2 --shard=${{ matrix.shard }}/3",
  ]);
  const artifact = workflow.jobs.ui.steps.find(step => step.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(artifact.if, "failure() || cancelled()");
  assert.equal(artifact.with.name, "ui-evidence-${{ matrix.shard }}-${{ github.run_attempt }}");
  assert.equal(artifact.with.path, ".ui-audit/runs/");
  assert.equal(artifact.with["include-hidden-files"], true);
});

test("container smoke reads the initialization-token setting before requiring a startup token", () => {
  for (const workflow of [parse(releaseWorkflowText), parse(validationWorkflowText)]) {
    const steps = Object.values(workflow.jobs).flatMap(job => job.steps);
    const smoke = steps.find(step => /Exercise .*Compose, backup, restore, and persistence/.test(step.name));
    assert.match(smoke.run, /if \[ "\$\(compose config --format json \| jq -r '\.services\.app\.environment\.PERPAY_SETUP_TOKEN_ENABLED'\)" = true \]; then\s+test -n "\$PERPAY_SMOKE_SETUP_TOKEN"\s+echo "::add-mask::\$PERPAY_SMOKE_SETUP_TOKEN"\s+else\s+test -z "\$PERPAY_SMOKE_SETUP_TOKEN"\s+fi/u);
  }
});

test("container validation is manual and exercises the real deployment lifecycle", () => {
  const workflow = parse(validationWorkflowText);
  assert.deepEqual(workflow.on, { workflow_dispatch: null });
  assert.deepEqual(Object.keys(workflow.jobs), ["validate"]);
  assert.equal(workflow.jobs.validate["runs-on"], "${{ matrix.runner }}");
  assert.equal(workflow.jobs.validate.strategy["fail-fast"], false);
  assert.deepEqual(workflow.jobs.validate.strategy.matrix.include, [
    { runner: "ubuntu-24.04", architecture: "amd64" },
    { runner: "ubuntu-24.04-arm", architecture: "arm64" },
  ]);
  const steps = workflow.jobs.validate.steps;
  const build = steps.find(step => step.name === "Build the application image");
  for (const required of [
    'docker build --platform "linux/${ARCHITECTURE}"',
    '--no-cache-filter runtime',
    '--label "org.opencontainers.image.revision=${GITHUB_SHA}"',
    'docker image inspect "$IMAGE"',
    '.[0].Architecture == $architecture',
    '.[0].Config.Labels["org.opencontainers.image.version"] == $version',
    '.[0].Config.Labels["org.opencontainers.image.revision"] == $revision',
  ]) assert.ok(build?.run.includes(required), `missing platform build verification: ${required}`);
  const scan = steps.find((step) => step.uses?.includes("aquasecurity/trivy-action@"));
  assert.equal(scan.with.severity, "HIGH,CRITICAL");
  assert.equal(scan.with["exit-code"], 1);
  const validation = steps.find(step => step.run?.includes("for baseline in 1.2.0 1.2.1; do"));
  for (const required of [
    'image="ghcr.io/mashiro0619/perpay:$baseline"',
    'docker pull --platform "linux/${ARCHITECTURE}" "$image"',
    'node scripts/validation/run-linux-validation.mjs --phase=upgrade',
    '--baseline-image="$image" --baseline-version="$baseline" --candidate-image="$IMAGE"',
    'node scripts/validation/run-linux-validation.mjs --phase=storage',
    '--baseline-image=ghcr.io/mashiro0619/perpay:1.2.0 --baseline-version=1.2.0 --candidate-image="$IMAGE"',
  ]) assert.ok(validation?.run.includes(required), `missing upgrade validation: ${required}`);
  assert.ok(steps.some(step => step.run?.includes('run-linux-validation.mjs --phase=recovery --candidate-image="$IMAGE"')));
  const evidence = steps.find(step => step.name === "Preserve validation reports");
  assert.equal(evidence?.if, "success() || hashFiles('.scratch/linux-validation/*/result.json') != ''");
  assert.equal(evidence?.with.path, ".scratch/linux-validation/*/result.json");
  assert.equal(evidence?.with["include-hidden-files"], true);
  assert.equal(evidence?.with["if-no-files-found"], "error");
  const smoke = steps.find(
    (step) => step.name === "Exercise Compose, backup, restore, and persistence",
  );
  for (const required of [
    'PERPAY_PUBLIC_URL: "http://localhost:6190"',
    'PERPAY_TRUSTED_PROXY_CIDRS: ""',
    "compose config --quiet",
    "compose config --services | LC_ALL=C sort",
    "compose_with_maintenance config --services | LC_ALL=C sort",
    "compose_with_maintenance config --images",
    "http://127.0.0.1:6190/healthz",
    'docker pause "$app_container"',
    "sleep 35",
    'docker unpause "$app_container"',
    "database_lease_recovered",
    '.Status == "healthy" and .Log[-1].ExitCode == 0 and .Log[-1].End != $previous',
    "{{.State.StartedAt}} {{.RestartCount}}",
    "node dist/backup/runner.js run-once",
    "node dist/backup/runner.js list-backups",
    "node dist/backup/runner.js probe",
    "node dist/backup/runner.js health",
    "compose run --rm --no-deps maintenance",
    "--confirm-replace-current-database",
    "compose down --volumes --remove-orphans",
  ]) {
    assert.equal(smoke?.run.includes(required), true, `missing manual smoke command: ${required}`);
  }
});

test("registry status accepts only authoritative manifest 200 and 404 responses", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(null, {
      status: calls.length === 1 ? 401 : 200,
      headers: calls.length === 1
        ? {
            "www-authenticate":
              'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:mashiro0619/perpay:pull"',
          }
        : undefined,
    });
  };
  const tokenFetch = async (url, options) => {
    if (String(url).startsWith("https://ghcr.io/token?")) {
      return new Response(JSON.stringify({ token: "a".repeat(32) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return fetchImpl(url, options);
  };
  assert.equal(
    await queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "0.1.0", tokenFetch),
    "exists",
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.method, "HEAD");
  assert.equal(calls[1].options.headers.Authorization, `Bearer ${"a".repeat(32)}`);

  assert.equal(
    await queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, { status: 404 })),
    "missing",
  );
  assert.equal(
    await queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "latest", async () =>
      new Response(null, { status: 404 })),
    "missing",
  );
  await assert.rejects(
    () => queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, { status: 403 })),
    /unexpected HTTP 403/u,
  );
});

test("registry digest lookup requires a canonical public digest header", async () => {
  assert.equal(
    await queryGhcrManifestDigest("ghcr.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, {
        status: 200,
        headers: { "docker-content-digest": `sha256:${"c".repeat(64)}` },
      })),
    `sha256:${"c".repeat(64)}`,
  );
  await assert.rejects(
    () => queryGhcrManifestDigest("ghcr.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, { status: 200 })),
    /canonical SHA-256 digest/u,
  );
  await assert.rejects(
    () => queryGhcrManifestDigest("ghcr.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, { status: 404 })),
    /unexpected HTTP 404/u,
  );
});

test("registry status rejects malformed authentication and input boundaries", async () => {
  await assert.rejects(
    () => queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer realm="https://evil.invalid/token",service="ghcr.io",scope="repository:mashiro0619/perpay:pull"',
        },
      })),
    /unexpected Bearer/u,
  );
  await assert.rejects(
    () => queryGhcrVersionTag("docker.io/mashiro0619/perpay", "0.1.0", async () =>
      new Response(null, { status: 404 })),
    /lowercase ghcr\.io repository/u,
  );
  await assert.rejects(
    () => queryGhcrVersionTag("ghcr.io/mashiro0619/perpay", "nightly", async () =>
      new Response(null, { status: 404 })),
    /latest or a canonical release version/u,
  );
});
