// Offer release installation only after a click, and keep the loaded page
// intact until its reader chooses Reload after the target server is healthy.
// Name the release that served the page beside the logo, under its name, and
// say once when it is newer than the one this browser last saw.
(() => {
  "use strict";

  const loadedBuild = document.querySelector('meta[name="chorus-ui-build"]')?.content || "";
  // loadedVersion is the Chorus release that served this page, or "" when the
  // page comes from a server that does not name it.
  const loadedVersion = document.querySelector('meta[name="chorus-version"]')?.content || "";
  // seenVersionKey stores the release this browser last loaded the dashboard from.
  const seenVersionKey = "chorus_seen_version";
  let uiChanged = false;
  let available = null;
  let progress = null;
  // arrived is a release newer than the one this browser last saw. The banner
  // names it, with a link to what changed, until it is dismissed.
  let arrived = "";

  // Render the existing banner for changed assets, an available release, the
  // accepted update, or a newly arrived release. Readiness takes precedence
  // over an asset-change hint, and every other notice over the arrival.
  function render() {
    const banner = document.getElementById("update-banner");
    const message = document.getElementById("update-message");
    const release = document.getElementById("update-release");
    const install = document.getElementById("btn-update-chorus");
    const reload = document.getElementById("btn-reload-ui");
    const dismiss = document.getElementById("btn-dismiss-update");
    const busy = progress?.status === "installing" || progress?.status === "restarting";
    const ready = progress?.status === "ready";
    const showReload = ready || progress?.status === "conflict" || (!progress && uiChanged);
    const welcome = Boolean(arrived) && !progress && !uiChanged && !available;
    banner.hidden = !progress && !uiChanged && !available && !welcome;
    banner.setAttribute("aria-busy", String(busy));
    reload.hidden = !showReload;
    install.hidden = showReload || (!progress && !available);
    install.disabled = busy;
    dismiss.hidden = !welcome;
    release.hidden = !(available || welcome) || showReload;
    if (available) {
      release.href = available.release_url;
      release.textContent = "Release notes";
    } else if (welcome) {
      release.href = releasePage(arrived);
      release.textContent = "What's new";
    }
    document.getElementById("brand").classList.toggle("is-new", welcome);
    install.textContent = progress?.status === "restart_failed" ? "Check again"
      : progress?.status === "error" ? "Try again"
      : busy ? "Updating…" : "Update & Restart";
    if (progress?.status === "installing") message.textContent = "Updating Chorus and its integrations…";
    else if (progress?.status === "restarting") message.textContent = `Waiting for Chorus v${progress.version} to restart…`;
    else if (ready) message.textContent = `Chorus v${progress.version} is running. Reload when you are ready.`;
    else if (progress) message.textContent = progress.error;
    else if (uiChanged) message.textContent = "Dashboard updated";
    else if (available) message.textContent = `Chorus v${available.latest_version} is available`;
    else if (welcome) message.textContent = `Now on Chorus v${arrived}`;
  }

  // showVersion names the release that served this page under the Chorus
  // name, linked to its release notes, and records it for this browser. It returns
  // that release when it is newer than the one recorded before, so the caller
  // can announce it once, and "" otherwise: on a first visit, the same
  // release, a downgrade, a damaged saved value, or when the browser refuses
  // storage (a release that cannot be recorded would be announced every time).
  function showVersion() {
    if (!loadedVersion) return "";
    const link = document.getElementById("brand-version");
    link.textContent = `v${loadedVersion}`;
    link.href = releasePage(loadedVersion);
    link.setAttribute("aria-label", `Chorus v${loadedVersion} release notes`);
    try {
      const seen = localStorage.getItem(seenVersionKey) || "";
      localStorage.setItem(seenVersionKey, loadedVersion);
      return versionAfter(loadedVersion, seen) ? loadedVersion : "";
    } catch {
      return "";
    }
  }

  // settle puts away the arrival notice. When Dismiss had focus, focus moves
  // to the conversation title, which follows the banner, is always shown, and
  // does not raise a phone's keyboard.
  function settle() {
    const hadFocus = document.activeElement === document.getElementById("btn-dismiss-update");
    arrived = "";
    render();
    if (hadFocus) document.getElementById("active-title")?.focus({ preventScroll: true });
  }

  // releasePage is the GitHub release page for version (MAJOR.MINOR.PATCH).
  function releasePage(version) {
    return `https://github.com/goadesign/chorus/releases/tag/v${version}`;
  }

  // versionAfter reports whether release a comes after release b. A value that
  // is not MAJOR.MINOR.PATCH, such as a damaged stored one, is never after.
  function versionAfter(a, b) {
    const parse = (version) => (/^\d+\.\d+\.\d+$/.test(version) ? version.split(".").map(Number) : null);
    const [x, y] = [parse(a), parse(b)];
    if (!x || !y) return false;
    for (let i = 0; i < 3; i++) {
      if (x[i] !== y[i]) return x[i] > y[i];
    }
    return false;
  }

  // A dashboard hosted by an embedding application may have no updater.
  // A failed availability check leaves coordination and existing reloads usable.
  async function check() {
    try {
      const response = await fetch("/update", { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!response.ok) return;
      const result = await response.json();
      if (typeof result.update_available !== "boolean" || typeof result.latest_version !== "string"
        || !result.latest_version || typeof result.release_url !== "string") return;
      const release = new URL(result.release_url);
      if (release.protocol !== "https:") return;
      available = result.update_available ? result : null;
      render();
    } catch {
      // Missing routes, offline servers, and unavailable GitHub checks are optional notices.
    }
  }

  // A 202 response fixes the target version. Poll only that readiness fact for
  // the server's 30-second stop/start window; retrying it never installs again.
  async function waitForServer(version) {
    progress = { status: "restarting", version };
    render();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      while (!controller.signal.aborted) {
        try {
          const response = await fetch("/healthz", { cache: "no-store", signal: controller.signal });
          if (response.ok && response.headers.get("X-Chorus-Version") === version) {
            progress = { status: "ready", version };
            render();
            return;
          }
        } catch {
          // Connection errors are expected while the old listener is replaced.
        }
        if (!controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 250));
      }
      progress = {
        status: "restart_failed", version,
        error: `Chorus v${version} has not become healthy yet. Check chorus status, then check again.`,
      };
      render();
    } finally {
      clearTimeout(timeout);
    }
  }

  // The button is the user's approval. The server owns download, installation,
  // setup, and restart; a browser request never retries those writes by itself.
  async function install() {
    progress = { status: "installing" };
    render();
    try {
      const response = await fetch("/update", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ version: available.latest_version }),
      });
      if (!response.ok) {
        const message = response.headers.get("Content-Type")?.includes("application/json")
          ? (await response.json()).error : await response.text();
        if (response.status === 409) {
          progress = { status: "conflict", error: `${message}. Reload to check the current version.` };
          render();
          return;
        }
        throw new Error(message || `HTTP ${response.status}`);
      }
      const result = await response.json();
      if (typeof result.version !== "string" || !result.version) throw new Error("The server did not report an update version.");
      if (response.status === 200 && result.status === "up_to_date") {
        progress = { status: "ready", version: result.version };
        render();
      } else if (response.status === 202 && result.status === "restarting") {
        await waitForServer(result.version);
      } else {
        throw new Error("The server did not confirm the update.");
      }
    } catch (error) {
      progress = { status: "error", error: `Could not complete the Chorus update: ${error.message}. Try again when ready.` };
      render();
    }
  }

  // Observe the same response header as before, including 304 responses.
  // Release availability must not hide an existing manual dashboard reload.
  function checkUIBuild(response) {
    const build = response.headers.get("X-Chorus-UI-Build");
    if (!loadedBuild || !build) return;
    uiChanged = loadedBuild !== build;
    render();
  }

  // Called once by the dashboard after its composer and event handlers exist.
  // A newly arrived release is announced only after the availability check
  // settles, so an available update never replaces the notice moments later.
  function start() {
    const arrival = showVersion();
    document.getElementById("btn-dismiss-update").addEventListener("click", settle);
    document.getElementById("btn-reload-ui").addEventListener("click", () => window.location.reload());
    document.getElementById("btn-update-chorus").addEventListener("click", () => {
      if (progress?.status === "installing" || progress?.status === "restarting") return;
      return progress?.status === "restart_failed" ? waitForServer(progress.version) : install();
    });
    return check().then(() => {
      arrived = arrival;
      render();
    });
  }

  window.ChorusUpdate = { start, checkUIBuild };
})();
