let allBrands = [];
let allTargets = [];
let allListings = [];
let pollInterval = null;

// Human-readable explanation per skip reason (base.py REASON_* constants).
// Keep identical to BLOCK_REASON_LABELS in src/components/ScanBanner.tsx.
const CAPTCHA_REASON_LABELS = {
    access_denied: 'Hard WAF block from this IP — not solvable by hand (needs PROXY_URL)',
    challenge_not_allowed: 'Interactive challenge skipped because CAPTCHA help is off',
    challenge_timeout: 'Challenge was not solved in time',
    cancelled: 'You cancelled the challenge',
    rechallenged_after_ack: 'Still challenged after you clicked Resume',
    unspecified: 'Skipped by the anti-bot guard'
};

// Live human-in-the-loop state, mirrored from /api/scan/status (the bridge is
// file-backed, so a challenge raised by a terminal worker.py run shows up here too).
let captchaPolicy = false;         // runtime toggle, persisted by the backend
let captchaVncUrl = "";            // noVNC URL of the live scan browser
let captchaDisplay = "";           // X display the headed scan browser runs on
let pendingCaptchaToken = null;    // challenge token currently shown in the banner
let autoOpenedCaptchaToken = null; // token we already auto-revealed the panel for

document.addEventListener("DOMContentLoaded", () => {
    loadBrands();
    loadTargets();
    loadFeed();
    loadStats();
    checkScanStatus();
    renderCaptchaPolicy();
});

function switchTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach(btn => btn.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach(pane => pane.classList.remove("active"));

    const btn = Array.from(document.querySelectorAll(".tab-btn")).find(b => b.getAttribute("onclick") && b.getAttribute("onclick").includes(tabId));
    if (btn) btn.classList.add("active");

    const pane = document.getElementById(`tab-${tabId}`);
    if (pane) pane.classList.add("active");

    if (tabId === "drops") loadPriceDrops();
    if (tabId === "feed") loadFeed();
}

async function loadStats() {
    try {
        const res = await fetch("/api/stats");
        const data = await res.json();
        document.getElementById("stat-brands").innerText = data.total_brands;
        document.getElementById("stat-targets").innerText = data.total_targets;
        document.getElementById("stat-listings").innerText = data.total_listings;
        document.getElementById("stat-new").innerText = data.new_today;
        document.getElementById("stat-drops").innerText = data.total_price_drops;
    } catch (e) {
        console.warn("Error loading stats:", e);
    }
}

async function loadBrands() {
    try {
        const res = await fetch("/api/brands");
        allBrands = await res.json();
        renderBrands(allBrands);
        populateBuilderPresets(allBrands);
    } catch (e) {
        console.error("Error loading brands:", e);
    }
}

function renderBrands(brands) {
    const container = document.getElementById("brand-grid");
    if (!container) return;

    if (!brands.length) {
        container.innerHTML = '<div style="color: #64748b; padding: 40px; grid-column: 1/-1; text-align: center;">No brands match your filter.</div>';
        return;
    }

    container.innerHTML = brands.map(b => {
        const mercariUrl = buildMercariUrl(b);
        const rakutenUrl = buildRakutenUrl(b);

        return `
            <div class="brand-card">
                <div class="brand-card-header">
                    <div>
                        <div class="brand-name">${escapeHtml(b.name)}</div>
                        ${b.japanese_name ? `<div class="brand-jp">${escapeHtml(b.japanese_name)}</div>` : ''}
                    </div>
                </div>

                <div class="brand-taxonomy">
                    ${b.mercari_brand_ids ? `<span class="badge badge-id">Mercari ID: ${escapeHtml(b.mercari_brand_ids)}</span>` : ''}
                    ${b.default_category_id ? `<span class="badge">Cat: ${escapeHtml(b.default_category_id)}</span>` : ''}
                    ${b.keyword ? `<span class="badge">KW: ${escapeHtml(b.keyword)}</span>` : ''}
                    ${b.exclude_keywords ? `<span class="badge badge-exclude">Excl: ${escapeHtml(b.exclude_keywords)}</span>` : ''}
                </div>

                <div class="brand-actions">
                    <a href="${mercariUrl}" target="_blank" class="btn btn-sm btn-mercari">Mercari Newest ↗</a>
                    <a href="${rakutenUrl}" target="_blank" class="btn btn-sm btn-rakuten">Rakuten (Used) ↗</a>
                    <button class="btn btn-sm btn-secondary" onclick="scanSingleBrand('${escapeHtml(b.name)}')">Scan Brand</button>
                </div>
            </div>
        `;
    }).join("");
}

function buildMercariUrl(b) {
    const params = new URLSearchParams();
    if (b.mercari_brand_ids) params.set("brand_id", b.mercari_brand_ids);
    if (b.default_category_id) params.set("category_id", b.default_category_id);
    if (b.keyword) params.set("keyword", b.keyword);
    if (b.exclude_keywords) params.set("exclude_keyword", b.exclude_keywords);
    params.set("sort", "created_time");
    params.set("order", "desc");
    return `https://jp.mercari.com/search?${params.toString()}`;
}

function buildRakutenUrl(b) {
    const query = b.keyword || b.name;
    const encoded = encodeURIComponent(`"${query}"`);
    return `https://search.rakuten.co.jp/search/mall/${encoded}/551177/?s=4`;
}

function filterBrands() {
    const term = (document.getElementById("brand-search").value || "").toLowerCase();
    const filtered = allBrands.filter(b => 
        b.name.toLowerCase().includes(term) || 
        (b.japanese_name && b.japanese_name.includes(term)) ||
        (b.mercari_brand_ids && b.mercari_brand_ids.includes(term)) ||
        (b.default_category_id && b.default_category_id.includes(term))
    );
    renderBrands(filtered);
}

async function loadFeed() {
    const platform = document.getElementById("feed-platform")?.value || "";
    try {
        const url = platform ? `/api/listings?platform=${platform}` : "/api/listings";
        const res = await fetch(url);
        allListings = await res.json();
        renderFeed(allListings);
        document.getElementById("feed-count").innerText = allListings.length;
    } catch (e) {
        console.error("Error loading feed:", e);
    }
}

function renderFeed(listings) {
    const container = document.getElementById("feed-grid");
    if (!container) return;

    if (!listings.length) {
        container.innerHTML = `
            <div style="grid-column: 1/-1; text-align: center; padding: 60px 20px; color: #64748b;">
                <p style="font-size: 16px; margin-bottom: 8px;">No listings recorded yet in SQLite database.</p>
                <p style="font-size: 13px;">Click <b>Scan Now</b> above or run <code>python worker.py --now</code> to crawl your targets.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = listings.map(it => {
        const tagClass = `tag-${it.platform}`;
        return `
            <div class="listing-card">
                <div class="listing-image-wrap">
                    ${it.image_url 
                        ? `<img src="${escapeHtml(it.image_url)}" class="listing-image" alt="${escapeHtml(it.title)}" onerror="this.src='/static/placeholder.png';">`
                        : `<div class="listing-placeholder">No Photo</div>`
                    }
                    <span class="platform-tag ${tagClass}">${escapeHtml(it.platform)}</span>
                </div>
                <div class="listing-body">
                    <div>
                        <div class="listing-brand">${escapeHtml(it.brand_name)}</div>
                        <div class="listing-title" title="${escapeHtml(it.title)}">${escapeHtml(it.title)}</div>
                    </div>
                    <div>
                        <div class="listing-price">¥${Number(it.price).toLocaleString()}</div>
                        <div class="listing-meta">Seen: ${it.first_seen_at.slice(0, 16)}</div>
                        <div style="margin-top: 10px;">
                            <a href="${escapeHtml(it.item_url)}" target="_blank" class="btn btn-sm btn-secondary" style="width: 100%;">View Listing ↗</a>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }).join("");
}

function filterFeed() {
    const term = (document.getElementById("feed-search").value || "").toLowerCase();
    const filtered = allListings.filter(it => 
        it.title.toLowerCase().includes(term) ||
        it.brand_name.toLowerCase().includes(term)
    );
    renderFeed(filtered);
}

async function loadPriceDrops() {
    const container = document.getElementById("drops-grid");
    if (!container) return;

    try {
        const res = await fetch("/api/price-drops");
        const drops = await res.json();

        if (!drops.length) {
            container.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: #64748b;">No price drops recorded yet. Price changes are tracked across consecutive daily scans.</div>`;
            return;
        }

        container.innerHTML = drops.map(d => `
            <div class="listing-card">
                <div class="listing-image-wrap">
                    ${d.image_url ? `<img src="${escapeHtml(d.image_url)}" class="listing-image">` : `<div class="listing-placeholder">No Photo</div>`}
                    <span class="platform-tag tag-${d.platform}">${escapeHtml(d.platform)}</span>
                </div>
                <div class="listing-body">
                    <div class="listing-brand">${escapeHtml(d.brand_name)}</div>
                    <div class="listing-title">${escapeHtml(d.title)}</div>
                    <div>
                        <div style="font-size: 13px; color: #94a3b8; text-decoration: line-through;">¥${Number(d.old_price).toLocaleString()}</div>
                        <div class="listing-price" style="color: #f87171;">¥${Number(d.new_price).toLocaleString()}</div>
                        <div class="listing-meta">Reduced: ${d.recorded_at.slice(0, 16)}</div>
                        <div style="margin-top: 8px;">
                            <a href="${escapeHtml(d.item_url)}" target="_blank" class="btn btn-sm btn-secondary" style="width: 100%;">Buy at Markdown ↗</a>
                        </div>
                    </div>
                </div>
            </div>
        `).join("");
    } catch (e) {
        console.error("Error loading price drops:", e);
    }
}

async function loadTargets() {
    try {
        const res = await fetch("/api/targets");
        allTargets = await res.json();
        renderTargetsTable(allTargets);
    } catch (e) {
        console.error("Error loading targets:", e);
    }
}

function renderTargetsTable(targets) {
    const tbody = document.getElementById("targets-table-body");
    if (!tbody) return;

    document.getElementById("targets-count-label").innerText = `${targets.length} Targets Loaded`;

    tbody.innerHTML = targets.map(t => `
        <tr>
            <td><span class="platform-tag tag-${t.platform}">${escapeHtml(t.platform)}</span></td>
            <td><b>${escapeHtml(t.brand_name || 'N/A')}</b></td>
            <td>${escapeHtml(t.label)}</td>
            <td><span class="badge">${escapeHtml(t.sort_mode)}</span></td>
            <td><a href="${escapeHtml(t.url)}" target="_blank" class="btn btn-sm btn-secondary">Open ↗</a></td>
        </tr>
    `).join("");
}

function filterTargetsTable() {
    const term = (document.getElementById("targets-search").value || "").toLowerCase();
    const filtered = allTargets.filter(t => 
        (t.brand_name && t.brand_name.toLowerCase().includes(term)) ||
        (t.label && t.label.toLowerCase().includes(term)) ||
        (t.platform && t.platform.toLowerCase().includes(term))
    );
    renderTargetsTable(filtered);
}

// Scan Triggering & Status Polling
async function triggerScan() {
    const btn = document.getElementById("btn-trigger-scan");
    btn.disabled = true;
    btn.innerText = "Triggering...";

    try {
        const res = await fetch(scanTriggerUrl(), { method: "POST" });
        const data = await res.json();
        if (res.status === 409) {
            alert("A scan is already actively running.");
        } else {
            checkScanStatus();
        }
    } catch (e) {
        alert("Failed to initiate scan: " + e);
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<span class="btn-icon">⚡</span> Scan Now';
    }
}

async function scanSingleBrand(brandName) {
    try {
        const res = await fetch(scanTriggerUrl({ brand: brandName }), { method: "POST" });
        if (res.status === 409) {
            alert("A scan is already actively running.");
        } else {
            alert(`Scan initiated for brand: ${brandName}`);
            checkScanStatus();
        }
    } catch (e) {
        alert("Failed to initiate single brand scan: " + e);
    }
}

async function checkScanStatus() {
    try {
        const res = await fetch("/api/scan/status");
        const data = await res.json();
        const pill = document.getElementById("scan-status-pill");
        const text = document.getElementById("scan-status-text");
        const banner = document.getElementById("captcha-banner");
        const bannerDetail = document.getElementById("captcha-banner-detail");
        const bannerLink = document.getElementById("captcha-banner-link");

        const prog = data.progress || {};

        // Runtime policy + the solve-surface coordinates (mirrors src/App.tsx).
        if (typeof data.captcha_policy === "boolean") captchaPolicy = data.captcha_policy;
        if (typeof data.vnc_url === "string") captchaVncUrl = data.vnc_url;
        if (typeof data.display === "string") captchaDisplay = data.display;
        renderCaptchaPolicy();
        renderBlockedTargets(prog.blocked_targets || []);

        if (data.is_running) {
            pill.className = "status-pill status-running";
            if (prog.awaiting_captcha) {
                text.innerText = `CAPTCHA pending for ${prog.awaiting_captcha.platform} — solve & resume`;
            } else {
                text.innerText = `Scanning: ${prog.scanned}/${prog.total} (New: ${prog.new}), blocked: ${prog.blocked || 0}`;
            }
        } else {
            pill.className = "status-pill status-idle";
            text.innerText = `Status: Idle${prog.blocked ? ` — ${prog.blocked} target(s) blocked by WAF` : ""}`;
        }

        // Show / hide the human-in-the-loop CAPTCHA banner on live pending state.
        if (prog.awaiting_captcha) {
            const cap = prog.awaiting_captcha;
            banner.style.display = "";
            bannerDetail.textContent = `${cap.platform} is asking you to solve an anti-bot challenge (live browser on DISPLAY ${captchaDisplay || ":99"}). Solve it in the panel below, then click Resume.`;
            bannerLink.href = cap.challenge_url || cap.url;
            pendingCaptchaToken = cap.token;
            // Auto-reveal the live browser once per token: hiding the panel while the
            // challenge is still pending must not make every poll pop it back open.
            if (cap.token && autoOpenedCaptchaToken !== cap.token) {
                autoOpenedCaptchaToken = cap.token;
                openSolvePanel();
            }
        } else {
            banner.style.display = "none";
            pendingCaptchaToken = null;
            hideSolvePanel();
        }
    } catch (e) {
        // quiet error
    }
}

async function ackCaptcha() {
    const token = pendingCaptchaToken;
    if (!token) return;
    try {
        await fetch(`/api/scan/ack?token=${encodeURIComponent(token)}`, { method: "POST" });
    } catch (e) {
        // ignore; polling will re-sync
    }
    // Clear the banner immediately; the next status poll confirms state.
    hideSolvePanel();
    checkScanStatus();
}

// Give up on the pending challenge: the blocked scan skips this target instead of
// re-navigating straight back into the same challenge (mirrors src/App.tsx).
async function cancelCaptcha() {
    try {
        await fetch("/api/captcha/cancel", { method: "POST" });
    } catch (e) {
        // backend briefly unreachable — the next poll re-syncs
    }
    hideSolvePanel();
    checkScanStatus();
}

// --- Embedded noVNC solve panel -------------------------------------------------
// The iframe shows the scan's own Playwright browser, so the challenge is solved on
// the very session the scan uses and the solved cookies persist in
// python_app/data/browser_profile. Only an interactive challenge is solvable here:
// a hard `access_denied` WAF block needs PROXY_URL (see CAPTCHA_REASON_LABELS).
function openSolvePanel() {
    const panel = document.getElementById("captcha-solve-panel");
    const frame = document.getElementById("captcha-solve-frame");
    if (!panel || !frame) return;
    if (captchaVncUrl && frame.getAttribute("src") !== captchaVncUrl) {
        frame.setAttribute("src", captchaVncUrl);
    }
    panel.style.display = "";
    const btn = document.getElementById("btn-captcha-solve");
    if (btn) btn.innerText = "🔒 Hide live browser";
}

function hideSolvePanel() {
    const panel = document.getElementById("captcha-solve-panel");
    if (panel) panel.style.display = "none";
    const btn = document.getElementById("btn-captcha-solve");
    if (btn) btn.innerText = "🔓 Solve live";
}

function toggleSolvePanel() {
    const panel = document.getElementById("captcha-solve-panel");
    if (!panel) return;
    if (panel.style.display === "none") {
        openSolvePanel();
    } else {
        hideSolvePanel();
    }
}

// --- Runtime CAPTCHA-help policy ------------------------------------------------
// Persisted on the backend, so it survives a reload and also applies to scans started
// from a terminal (`worker.py`).
function renderCaptchaPolicy() {
    const label = document.getElementById("captcha-policy-label");
    const btn = document.getElementById("btn-captcha-policy");
    if (label) label.innerText = `CAPTCHA help: ${captchaPolicy ? "ON" : "OFF"}`;
    if (btn) btn.innerText = captchaPolicy ? "Turn OFF" : "Turn ON";
}

async function toggleCaptchaPolicy() {
    const next = !captchaPolicy;
    captchaPolicy = next; // optimistic — the next status poll confirms the real value
    renderCaptchaPolicy();
    try {
        const res = await fetch(`/api/captcha/policy?allow=${next}`, { method: "POST" });
        const body = await res.json();
        if (typeof body.allow_captcha === "boolean") captchaPolicy = body.allow_captcha;
        if (typeof body.vnc_url === "string") captchaVncUrl = body.vnc_url;
        if (typeof body.display === "string") captchaDisplay = body.display;
    } catch (e) {
        captchaPolicy = !next; // roll back: the backend never accepted it
    }
    renderCaptchaPolicy();
}

// --- Targets the anti-bot guard skipped, with the reason ------------------------
function renderBlockedTargets(blocks) {
    const panel = document.getElementById("blocked-panel");
    const list = document.getElementById("blocked-panel-list");
    const title = document.getElementById("blocked-panel-title");
    if (!panel || !list) return;
    if (!blocks.length) {
        panel.style.display = "none";
        list.innerHTML = "";
        return;
    }
    if (title) title.innerText = `Skipped by the anti-bot guard (${blocks.length})`;
    panel.style.display = "";
    list.innerHTML = blocks.map(b => {
        const reason = CAPTCHA_REASON_LABELS[b.reason] || CAPTCHA_REASON_LABELS.unspecified;
        const url = b.url || "#";
        return `<div class="blocked-item"><strong>${b.platform || "unknown"}</strong> · ${reason} — <a href="${url}" target="_blank" rel="noopener">${url}</a></div>`;
    }).join("");
}

// --- Scan triggering ------------------------------------------------------------
// With CAPTCHA help ON the scan must be headed: a headless browser renders nothing a
// human could look at in the embedded noVNC panel.
function scanTriggerUrl(extraParams) {
    const params = new URLSearchParams();
    if (captchaPolicy) {
        params.set("allow_captcha", "true");
        params.set("headed", "true");
    }
    Object.entries(extraParams || {}).forEach(([key, value]) => params.set(key, value));
    const qs = params.toString();
    return qs ? `/api/scan?${qs}` : "/api/scan";
}

// Keep the status, the CAPTCHA policy and the skipped-target list fresh on a light
// interval (a single consolidated poll; the DOMContentLoaded handler used to add a
// second one). It also surfaces a challenge raised by a terminal `worker.py` run.
if (!window.__captchaSyncInterval) {
    window.__captchaSyncInterval = setInterval(checkScanStatus, 2500);
}

// Query Builder Logic
function populateBuilderPresets(brands) {
    const select = document.getElementById("qb-brand-select");
    if (!select) return;
    brands.forEach(b => {
        const opt = document.createElement("option");
        opt.value = b.name;
        opt.innerText = `${b.name} (${b.japanese_name || ''})`;
        select.appendChild(opt);
    });
}

function fillBuilderFromBrand() {
    const name = document.getElementById("qb-brand-select").value;
    const b = allBrands.find(x => x.name === name);
    if (!b) return;

    document.getElementById("qb-brand").value = b.name;
    document.getElementById("qb-brand-ids").value = b.mercari_brand_ids || "";
    document.getElementById("qb-cat").value = b.default_category_id || "";
    document.getElementById("qb-keyword").value = b.keyword || "";
    document.getElementById("qb-exclude").value = b.exclude_keywords || "";
    updateBuilderPreview();
}

async function updateBuilderPreview() {
    const platform = document.getElementById("qb-platform").value;
    const brand = document.getElementById("qb-brand").value;
    const brandIds = document.getElementById("qb-brand-ids").value;
    const cat = document.getElementById("qb-cat").value;
    const kw = document.getElementById("qb-keyword").value;
    const excl = document.getElementById("qb-exclude").value;
    const sort = document.getElementById("qb-sort").value;

    try {
        const params = new URLSearchParams({
            platform: platform,
            brand_name: brand,
            brand_id: brandIds,
            category_id: cat,
            keyword: kw,
            exclude: excl,
            sort_mode: sort
        });
        const res = await fetch(`/api/builder?${params.toString()}`, { method: "POST" });
        const data = await res.json();
        
        const urlBox = document.getElementById("qb-url-box");
        const launchBtn = document.getElementById("qb-launch-btn");
        urlBox.innerText = data.url;
        launchBtn.href = data.url;

        const paramsList = document.getElementById("qb-params-list");
        paramsList.innerHTML = `
            <li><b>Platform:</b> ${platform.toUpperCase()}</li>
            <li><b>Sort:</b> ${sort === "price" ? "Lowest price first" : "Newest arrivals first"}</li>
            ${brandIds ? `<li><b>Mercari Brand IDs:</b> ${escapeHtml(brandIds)}</li>` : ''}
            ${cat ? `<li><b>Category ID:</b> ${escapeHtml(cat)}</li>` : ''}
            ${kw ? `<li><b>Keyword:</b> ${escapeHtml(kw)}</li>` : ''}
            ${excl ? `<li><b>Excluded:</b> ${escapeHtml(excl)}</li>` : ''}
        `;
    } catch (e) {
        console.error("Builder preview error:", e);
    }
}

function copyBuilderUrl() {
    const url = document.getElementById("qb-url-box").innerText;
    navigator.clipboard.writeText(url);
    alert("Search URL copied to clipboard!");
}

function escapeHtml(str) {
    if (!str) return "";
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
