const axios = require("axios");
const net = require("net");
const http = require("http");
const { exec } = require("child_process");
const fs = require("fs");

// ============================================================
// TP-LINK ROUTER (TL-WR820N v2, FW 1.12.30)
//
// Dynamic configuration version.
//
// IMPORTANT:
//   - Router IP is supplied at runtime.
//   - Router port is supplied at runtime.
//   - Router password is supplied at runtime.
//   - Router password is NEVER read from environment variables,
//     NEVER stored in this module and NEVER logged.
//
// Supported operations:
//
//   getConnectedDevices()
//   getWifiOnOffStatus()
//   disableWifi(isEnabled, wifiType)
//   sleep()
//   alert()
//
// Also exports:
//
//   createRouterClient(config)
//
// The client object created by createRouterClient() is intended
// for the HomeGuard Router Factory / TPLinkRouter adapter.
// ============================================================


// ============================================================
// DEFAULT CONFIGURATION
// ============================================================

const DEFAULT_ROUTER_PORT = 80;

const LOG_ROUTER_RESPONSE = true;

// digi wifiType -> TP-Link SSID layers
const WIFI_TYPE_MAP = {
    1: { layers: "1,1,0", label: "MAIN" },
    2: { layers: "1,2,0", label: "GUEST" }
};

// getConnectedDevices(): the router's client table also remembers
// devices that connected before.
//
// Like the router's own web UI, a client counts as connected only
// when online === "1".
//
// By default only WIRELESS clients are returned.
const INCLUDE_WIRED_CLIENTS = false;

// Set true to also return remembered/offline entries.
const INCLUDE_OFFLINE_CLIENTS = false;

// Run with TPLINK_DEBUG=1 to print every raw client-table row.
const DEBUG_CLIENT_TABLE = process.env.TPLINK_DEBUG === "1";

// After a wrong-password reply, stop trying for this long.
// This protects the router from repeated failed login attempts.
const AUTH_FAIL_COOLDOWN_MS = 5 * 60 * 1000;

const OID_CLIENTS = 13;
const OID_MBSSID = 33;

const ZERO_MAC = "00:00:00:00:00:00";


// ============================================================
// TP-LINK PROTOCOL CONSTANTS
// ============================================================

const DEFAULT_KEY =
    "yLwVl0zKqws7LgKPRQ84Mdt708T1qQ3Ha7xv3H7NyU84p21BriUWBU43odz3iP4rBL3cD02KZciXTysVXiV8ngg6vL48rPJyAUw0HurW20xqxv9aYb4M9wK1Ae0wlro510qXeU07kV57fQMc8L6aLgMLwygtc0F10a0Dg70TOoouyFhdysuRMO51yY5ZlOZZLEal1h0t9YQW0Ko7oBwmCAHoic4HYbUyVeU3sfQ1xtXcPcf1aT303wAQhv66qzW";


/**
 * Port of $.su.encrypt from the router's
 * /js/libs/tpEncrypt.new.js
 */
function encryptPassword(nonce, password, key) {
    key = key || DEFAULT_KEY;

    const pwd = password || "RDpbLfCPsJZ7fiv";

    const n = nonce.length;
    const p = pwd.length;
    const len = Math.max(n, p);

    let out = "";

    for (let c = 0; c < len; c++) {

        let s = 187;
        let x = 187;

        if (n <= c) {
            x = pwd.charCodeAt(c);
        }
        else if (p <= c) {
            s = nonce.charCodeAt(c);
        }
        else {
            s = nonce.charCodeAt(c);
            x = pwd.charCodeAt(c);
        }

        out += key.charAt((s ^ x) % key.length);
    }

    return out;
}


/**
 * Parse TP-Link plain-text response.
 *
 * Example:
 *
 * 00000
 * id 13|1,0,0
 * mac 0 aa-bb-cc-dd-ee-ff
 * ip 0 192.168.1.100
 *
 */
function parseResponse(text) {

    const lines = String(text || "").split("\r\n");

    const status = lines.shift();

    const blocks = [];

    let cur = null;

    for (const line of lines) {

        if (!line) {
            continue;
        }

        const parts = line.split(" ");

        if (parts[0] === "id" && parts.length === 2) {

            const [oid, layers] = parts[1].split("|");

            cur = {
                id: Number(oid),
                layers,
                data: {}
            };

            blocks.push(cur);
        }
        else if (cur) {

            const dec = (v) => {

                try {
                    return decodeURIComponent(v);
                }
                catch (e) {
                    return v;
                }

            };

            if (parts.length === 2) {

                cur.data[parts[0]] = dec(parts[1]);

            }
            else {

                (cur.data[parts[0]] ||= [])[Number(parts[1])] =
                    dec(parts.slice(2).join(" "));

            }
        }
    }

    return {
        status,
        blocks
    };
}


// ============================================================
// SSID WRITE FIELD ORDER
// ============================================================

const SSID_FIELDS = [
    "uUnit",
    "cSsidPrefix",
    "uRadiusIp",
    "uRadiusGKUpdateIntvl",
    "uPskGKUpdateIntvl",

    ["uKeyLength", "cKeyVal"],

    "uRadiusPort",
    "uKeyType",
    "uDefaultKey",
    "bEnable",
    "bBcastSsid",
    "cSsid",
    "bSecurityEnable",
    "uAuthType",
    "uWEPSecOpt",
    "uRadiusSecOpt",
    "uPSKSecOpt",
    "uRadiusEncryptType",
    "uPSKEncryptType",
    "cRadiusSecret",
    "cPskSecret",
    "bSecCheck",
    "bEnabled",
    "cUsrPIN",
    "bConfigured",
    "bIsLocked",
    "bEnRtPIN",
    "bWifiBtnRecEnable",
    "SecurityType",
    "uVid",
    "bMumimo",
    "bMwdsEnable"
];


/**
 * Rebuild the complete SSID block from a fresh router read,
 * changing ONLY bEnable.
 */
function buildSsidBlock(layers, data, bEnable) {

    const v = {
        ...data,
        bEnable: String(bEnable)
    };

    let s = `id ${OID_MBSSID}|${layers}\r\n`;

    for (const f of SSID_FIELDS) {

        if (Array.isArray(f)) {

            for (let i = 0; i < 4; i++) {

                for (const k of f) {

                    s += `${k} ${i} ${encodeURIComponent(
                        (v[k] || [])[i] ?? ""
                    )}\r\n`;

                }

            }

        }
        else {

            s += `${f} ${encodeURIComponent(
                v[f] ?? ""
            )}\r\n`;

        }
    }

    return s;
}


// ============================================================
// AUTH STATE
// ============================================================

const AUTH_STATE_TEXT = {
    "00000": "full (too many sessions open)",
    "00001": "locked (too many wrong attempts)",
    "00002": "timeout",
    "00003": "wrong password",
    "00004": "normal",
    "00005": "invalid",
    "00006": "illegal password"
};


// ============================================================
// TP-LINK CLIENT
// ============================================================

class TPLinkRouterClient {

    constructor(config = {}) {

        this.routerIp = String(
            config.ip ||
            config.routerIp ||
            config.host ||
            ""
        ).trim();

        this.routerPort = Number(
            config.port ||
            config.routerPort ||
            DEFAULT_ROUTER_PORT
        );

        /*
         * Password is deliberately held only in memory.
         *
         * It is NOT:
         *   - stored in DB
         *   - written to a file
         *   - written to logs
         *   - read from process.env
         */
        this.routerPassword = String(
            config.password ||
            config.routerPassword ||
            ""
        );

        this.sessionId = null;

        this.authBlockedUntil = 0;

        if (!this.routerIp) {
            throw new Error("TP-Link router IP is required");
        }

        if (!this.routerPassword) {
            throw new Error("TP-Link router password is required");
        }

        if (!Number.isInteger(this.routerPort) ||
            this.routerPort <= 0 ||
            this.routerPort > 65535) {

            throw new Error(
                `Invalid TP-Link router port: ${this.routerPort}`
            );
        }

        // this.baseUrl =
        //     `http://${this.routerIp}:${this.routerPort}`;

        this.baseUrl = `http://${this.routerIp}`;

        this.httpAgent = new http.Agent({
            keepAlive: false
        });

        this.session = axios.create({

            baseURL: this.baseUrl,

            timeout: 10000,

            validateStatus: () => true,

            httpAgent: this.httpAgent,

            responseType: "text",

            transformResponse: [
                (d) => d
            ],

            headers: {
                "Connection": "close"
            }

        });
    }


    // ========================================================
    // CONFIGURATION
    // ========================================================

    updateConfig(config = {}) {

        if (config.ip !== undefined ||
            config.routerIp !== undefined ||
            config.host !== undefined) {

            const newIp = String(
                config.ip ||
                config.routerIp ||
                config.host ||
                ""
            ).trim();

            if (!newIp) {
                throw new Error(
                    "TP-Link router IP cannot be empty"
                );
            }

            this.routerIp = newIp;
        }


        if (config.port !== undefined ||
            config.routerPort !== undefined) {

            const newPort = Number(
                config.port ||
                config.routerPort
            );

            if (!Number.isInteger(newPort) ||
                newPort <= 0 ||
                newPort > 65535) {

                throw new Error(
                    `Invalid TP-Link router port: ${newPort}`
                );
            }

            this.routerPort = newPort;
        }


        if (config.password !== undefined ||
            config.routerPassword !== undefined) {

            const newPassword = String(
                config.password ??
                config.routerPassword ??
                ""
            );

            if (!newPassword) {
                throw new Error(
                    "TP-Link router password cannot be empty"
                );
            }

            /*
             * Password changed.
             *
             * Existing router session was authenticated with
             * the old password, therefore discard it.
             */
            this.routerPassword = newPassword;

            this.sessionId = null;
        }


        // this.baseUrl =
        //     `http://${this.routerIp}:${this.routerPort}`;


        this.baseUrl = `http://${this.routerIp}`;

        /*
         * Re-create Axios instance because baseURL may have changed.
         */
        this.session = axios.create({

            baseURL: this.baseUrl,

            timeout: 10000,

            validateStatus: () => true,

            httpAgent: this.httpAgent,

            responseType: "text",

            transformResponse: [
                (d) => d
            ],

            headers: {
                "Connection": "close"
            }

        });

        return this;
    }


    // ========================================================
    // LOGGING
    // ========================================================

    logRouterResponse(
        operation,
        responseCode,
        responseBody
    ) {

        if (!LOG_ROUTER_RESPONSE) {
            return;
        }

        /*
         * Never print responseBody.
         *
         * It may contain:
         *   - SSID password
         *   - router secrets
         *   - other sensitive configuration
         */

        console.log(`
==================== ROUTER RESPONSE ====================
Operation : ${operation}
HTTP Code : ${responseCode}
Length    : ${responseBody ? responseBody.length : 0}
==========================================================
        `.trim());
    }


    // ========================================================
    // BASIC UTILITIES
    // ========================================================

    async sleep(ms) {

        return new Promise(
            resolve => setTimeout(resolve, ms)
        );

    }


    isRunningInTermux() {

        return !!process.env.PREFIX &&
            process.env.PREFIX.includes("com.termux");

    }


    alert(message, soundPath = null) {

        try {

            const platform = process.platform;

            if (this.isRunningInTermux()) {

                if (soundPath &&
                    fs.existsSync(soundPath)) {

                    exec(
                        `termux-media-player play "${soundPath}"`
                    );

                }
                else {

                    exec(
                        `termux-tts-speak "${message}"`
                    );

                }

            }
            else if (platform === "darwin") {

                if (soundPath &&
                    fs.existsSync(soundPath)) {

                    exec(
                        `afplay "${soundPath}"`
                    );

                }
                else {

                    exec(
                        `say "${message}"`
                    );

                }

            }
            else {

                console.warn(
                    `⚠️ Platform ${platform} not supported for alert()`
                );

            }

        }
        catch (err) {

            console.error(
                "⚠️ Alert failed:",
                err.message || err
            );

        }

    }


    // ========================================================
    // HTTP
    // ========================================================

    async postCode(
        code,
        asyn,
        body = "",
        useSession = true
    ) {

        let url =
            `/?code=${code}&asyn=${asyn}`;

        if (useSession && this.sessionId) {

            url +=
                `&id=${encodeURIComponent(this.sessionId)}`;

        }


        const res = await this.session.post(
            url,
            body,
            {

                headers: {

                    "Content-Type":
                        "text/plain;charset=UTF-8",

                    "X-Requested-With":
                        "XMLHttpRequest",

                    "Origin":
                        this.baseUrl,

                    "Referer":
                        `${this.baseUrl}/`

                }

            }
        );


        return {

            status: res.status,

            text:
                typeof res.data === "string"
                    ? res.data
                    : String(res.data ?? "")

        };

    }


    // ========================================================
    // READ BLOCKS
    // ========================================================

    async readBlocks(...specs) {

        const res = await this.postCode(
            2,
            1,
            specs.join("#")
        );


        if (res.status === 401) {
            return "SESSION_EXPIRED";
        }


        const parsed =
            parseResponse(res.text);


        if (
            res.status !== 200 ||
            parsed.status !== "00000"
        ) {

            throw new Error(
                `read ${specs.join(",")} failed: ` +
                `HTTP ${res.status} ` +
                `${JSON.stringify(res.text.slice(0, 40))}`
            );

        }


        return parsed.blocks;

    }


    // ========================================================
    // ROUTER CONNECTIVITY
    // ========================================================

    async checkRouter() {

        return new Promise((resolve) => {

            const socket =
                new net.Socket();

            socket.setTimeout(2000);

            socket.on(
                "connect",
                () => {

                    socket.destroy();

                    resolve(true);

                }
            );


            socket.on(
                "timeout",
                () => {

                    socket.destroy();

                    resolve(false);

                }
            );


            socket.on(
                "error",
                () => {

                    socket.destroy();

                    resolve(false);

                }
            );


            socket.connect(
                this.routerPort,
                this.routerIp
            );

        });

    }


    // ========================================================
    // AUTHENTICATION
    // ========================================================

    async authenticate() {

        if (!this.routerPassword) {

            console.error(
                "❌ TP-Link password not configured"
            );

            return false;

        }


        if (
            Date.now() <
            this.authBlockedUntil
        ) {

            const mins =
                Math.ceil(
                    (
                        this.authBlockedUntil -
                        Date.now()
                    ) / 60000
                );


            console.warn(
                `⚠️ Skipping TP-Link login: ` +
                `paused ${mins} min after a wrong-password reply`
            );

            return false;

        }


        try {

            /*
             * Stage 1:
             *
             * Router intentionally returns authentication
             * information.
             */

            const info =
                await this.postCode(
                    7,
                    1,
                    "",
                    false
                );


            const l =
                info.text.split("\r\n");


            if (
                l.length < 5 ||
                !l[3] ||
                !l[4]
            ) {

                console.warn(
                    "⚠️ Unexpected TP-Link auth-info response"
                );

                return false;

            }


            /*
             * Stage 2:
             *
             * Encrypt the dynamically supplied password.
             *
             * THIS is the important change from the old version.
             */

            const stage1 =
                encryptPassword(
                    // l[3],
                    this.routerPassword
                );


            const token =
                encryptPassword(
                    l[3],
                    stage1,
                    l[4]
                );


            const res =
                await this.session.post(
                    `/?code=7&asyn=0&id=${encodeURIComponent(token)}`,
                    "",
                    {

                        headers: {

                            "Content-Type":
                                "text/plain;charset=UTF-8",

                            "X-Requested-With":
                                "XMLHttpRequest",

                            "Origin":
                                this.baseUrl,

                            "Referer":
                                `${this.baseUrl}/`

                        }

                    }
                );


            const text =
                typeof res.data === "string"
                    ? res.data
                    : "";


            this.logRouterResponse(
                "AUTHENTICATE",
                res.status,
                text
            );


            if (
                res.status === 200 &&
                text.startsWith("00000")
            ) {

                this.sessionId = token;

                console.log(
                    "✅ TP-Link router authentication successful"
                );

                return true;

            }


            const state =
                text.split("\r\n")[1] || "";


            console.warn(
                `⚠️ TP-Link authentication failed: ` +
                `${AUTH_STATE_TEXT[state] ||
                `HTTP ${res.status}`}`
            );


            /*
             * Protect the router from repeated bad passwords.
             */

            if (
                state === "00003" ||
                state === "00006" ||
                state === "00001"
            ) {

                this.authBlockedUntil =
                    Date.now() +
                    AUTH_FAIL_COOLDOWN_MS;

            }


            return false;

        }
        catch (err) {

            console.error(
                "❌ TP-Link authentication network error:",
                err.message
            );

            return false;

        }

    }


    // ========================================================
    // LOGOUT
    // ========================================================

    async logout() {

        if (!this.sessionId) {
            return;
        }


        try {

            await this.postCode(
                11,
                0
            );

        }
        catch (err) {

            // Best effort only.

        }


        this.sessionId = null;

    }


    // ========================================================
    // SESSION RETRY
    // ========================================================

    async withSessionRetry(actionBlock) {

        const isOnline =
            await this.checkRouter();


        if (!isOnline) {

            console.error(
                `❌ TP-Link router is offline ` +
                `(${this.routerIp}:${this.routerPort})`
            );

            return null;

        }


        let authSuccess =
            await this.authenticate();


        if (!authSuccess) {

            console.error(
                "❌ TP-Link router authentication failed"
            );

            return null;

        }


        try {

            let result =
                await actionBlock();


            /*
             * Router session expired.
             *
             * Re-authenticate once using the CURRENT
             * in-memory password.
             */

            if (result === "SESSION_EXPIRED") {

                console.warn(
                    "⚠️ TP-Link session expired. " +
                    "Re-authenticating once..."
                );


                this.sessionId = null;


                authSuccess =
                    await this.authenticate();


                if (!authSuccess) {

                    console.error(
                        "❌ Session expired and " +
                        "TP-Link re-authentication failed"
                    );

                    return null;

                }


                result =
                    await actionBlock();

            }


            return result;

        }
        finally {

            /*
             * TL-WR820N only permits a limited number
             * of simultaneous sessions.
             */

            await this.logout();

        }

    }


    // ========================================================
    // CONNECTED DEVICES
    // ========================================================

    async getConnectedDevices() {

        return await this.withSessionRetry(
            async () => {

                try {

                    const blocks =
                        await this.readBlocks(
                            `${OID_CLIENTS}|1,0,0`
                        );


                    if (
                        blocks ===
                        "SESSION_EXPIRED"
                    ) {

                        return "SESSION_EXPIRED";

                    }


                    const d =
                        (
                            blocks[0] &&
                            blocks[0].data
                        ) || {};


                    const macs =
                        d.mac || [];


                    const devices = [];

                    const rawRows = [];



                    for (let i = 0; i < macs.length; i++) {
                        const mac = String(macs[i] || "")
                            .replace(/-/g, ":")
                            .toUpperCase();

                        if (!mac || mac === ZERO_MAC) continue;

                        // Preserve the original TP-Link field interpretation.
                        const type = String((d.type || [])[i] || "0");
                        const online = String((d.online || [])[i] || "0");
                        const ip = (d.ip || [])[i] || "";
                        const hostname =
                            (d.name || [])[i] ||
                            (d.reserved_name || [])[i] ||
                            "";

                        const isWireless = type !== "0";
                        const isOnlineFlag = online === "1";

                        // Diagnostic information for every non-zero MAC entry.
                        rawRows.push({
                            mac,
                            ip,
                            hostname,
                            type,
                            connection: isWireless ? "WIRELESS" : "WIRED",
                            online,
                            blocked: (d.blocked || [])[i],
                            rssi: (d.aveRssi || [])[i]
                        });

                        // Original working implementation's filtering rule.
                        if (
                            !isWireless ||
                            !isOnlineFlag
                    
                        ) {
                            continue;
                        }

                        devices.push({
                            hostname,
                            MACAddress: mac,
                            ipAddress: ip
                        });
                    }

                    // Always print the raw router client table during diagnosis.
                    console.log("\n========== TP-LINK RAW CLIENT TABLE ==========");
                    console.table(rawRows);

                    console.log("\n========== FILTERED CONNECTED DEVICES ==========");
                    console.table(devices);
                    console.log(`Connected devices found: ${devices.length}`);
                    console.log("================================================\n");



                    if (DEBUG_CLIENT_TABLE) {

                        console.log(
                            "TP-Link raw client table " +
                            "(type 0=wired, >0=wireless; " +
                            "online 1=connected):"
                        );

                        console.table(
                            rawRows
                        );

                    }


                    this.logRouterResponse(
                        "GET_CONNECTED_DEVICES",
                        200,
                        JSON.stringify(devices)
                    );


                    console.log(
                        `Connected devices found: ${devices.length}`
                    );


                    return devices;

                }
                catch (err) {

                    console.error(
                        "❌ Failed to read connected devices:",
                        err.message
                    );

                    return [];

                }

            }
        );

    }


    // ========================================================
    // WIFI STATUS
    // ========================================================

    async getWifiOnOffStatus() {

        return await this.withSessionRetry(
            async () => {

                try {

                    const blocks =
                        await this.readBlocks(
                            `${OID_MBSSID}|1,1,0`,
                            `${OID_MBSSID}|1,2,0`
                        );


                    if (
                        blocks ===
                        "SESSION_EXPIRED"
                    ) {

                        return "SESSION_EXPIRED";

                    }


                    const find =
                        (layers) =>
                            blocks.find(
                                b =>
                                    b.layers === layers
                            );


                    const main =
                        find(
                            WIFI_TYPE_MAP[1].layers
                        );


                    const guest =
                        find(
                            WIFI_TYPE_MAP[2].layers
                        );


                    if (!main || !guest) {

                        console.warn(
                            "⚠️ TP-Link returned " +
                            "an incomplete Wi-Fi status"
                        );

                        return [];

                    }


                    this.logRouterResponse(
                        "GET_WIFI_STATUS",
                        200,
                        ""
                    );


                    return [

                        {
                            frequency: 1,
                            ssid: "VAP0",

                            isEnabled:
                                main.data.bEnable === "1",

                            name:
                                main.data.cSsid || ""

                        },

                        {
                            frequency: 2,
                            ssid: "VAP1",

                            isEnabled:
                                guest.data.bEnable === "1",

                            name:
                                guest.data.cSsid || ""

                        }

                    ];

                }
                catch (err) {

                    console.error(
                        "❌ Failed to read TP-Link Wi-Fi status:",
                        err.message
                    );

                    return [];

                }

            }
        );

    }


    // ========================================================
    // WIFI ENABLE / DISABLE
    // ========================================================

    async disableWifi(
        isEnabled,
        wifiType = 1
    ) {

        const target =
            WIFI_TYPE_MAP[wifiType];


        if (!target) {

            console.error(
                `❌ Invalid Wi-Fi type: ${wifiType} ` +
                `(use 1 = main, 2 = guest)`
            );

            return null;

        }


        return await this.withSessionRetry(
            async () => {

                try {

                    console.log(
                        `TP-Link Wi-Fi request: ` +
                        `${target.label} ` +
                        `enabled=${isEnabled}`
                    );


                    /*
                     * The router UI writes the COMPLETE
                     * SSID block.
                     *
                     * Therefore read first and change
                     * only bEnable.
                     */

                    const blocks =
                        await this.readBlocks(
                            `${OID_MBSSID}|${target.layers}`
                        );


                    if (
                        blocks ===
                        "SESSION_EXPIRED"
                    ) {

                        return "SESSION_EXPIRED";

                    }


                    const cur =
                        blocks.find(
                            b =>
                                b.layers ===
                                target.layers
                        );


                    if (
                        !cur ||
                        !cur.data.cSsid
                    ) {

                        console.error(
                            "❌ Could not read current " +
                            "SSID settings - refusing to write"
                        );

                        return null;

                    }


                    const body =
                        buildSsidBlock(
                            target.layers,
                            cur.data,
                            isEnabled ? 1 : 0
                        );


                    const res =
                        await this.postCode(
                            1,
                            0,
                            body
                        );


                    if (res.status === 401) {

                        return "SESSION_EXPIRED";

                    }


                    this.logRouterResponse(
                        `SET_WIFI_${target.label}_` +
                        `${isEnabled
                            ? "ENABLE"
                            : "DISABLE"}`,
                        res.status,
                        res.text
                    );


                    if (
                        res.status !== 200 ||
                        !res.text.startsWith("00000")
                    ) {

                        console.error(
                            `❌ Router rejected Wi-Fi change: ` +
                            `HTTP ${res.status} ` +
                            `${JSON.stringify(
                                res.text.slice(0, 40)
                            )}`
                        );

                        return null;

                    }


                    console.log(
                        `✅ TP-Link ${target.label} Wi-Fi ` +
                        `set to enabled=${isEnabled}`
                    );


                    return true;

                }
                catch (err) {

                    console.error(
                        "❌ Wi-Fi change communication failed:",
                        err.message
                    );

                    return null;

                }

            }
        );

    }


    // ========================================================
    // CLEANUP
    // ========================================================

    async dispose() {

        await this.logout();

        try {

            this.httpAgent.destroy();

        }
        catch (err) {
            // best effort
        }

        this.routerPassword = "";

    }

}


// ============================================================
// FACTORY
// ============================================================

/**
 * Create an isolated TP-Link router client.
 *
 * Example:
 *
 * const router = createRouterClient({
 *     ip: "192.168.1.3",
 *     port: 80,
 *     password: routerPassword
 * });
 *
 * const devices = await router.getConnectedDevices();
 */
function createRouterClient(config = {}) {

    return new TPLinkRouterClient(config);

}


// ============================================================
// BACKWARD-COMPATIBILITY DEFAULT CLIENT
// ============================================================
//
// These functions are retained so the original TP-Link test
// program can still use this file.
//
// HOWEVER:
//
// The old hard-coded password has deliberately been removed.
//
// For direct standalone usage:
//
//   const router = createRouterClient({
//       ip: "192.168.1.3",
//       port: 80,
//       password: "your-password"
//   });
//
// Then:
//
//   await router.getConnectedDevices();
//
// ============================================================

let defaultClient = null;


function getDefaultClient() {

    if (!defaultClient) {

        const ip =
            process.env.TPLINK_ROUTER_IP;

        const port =
            process.env.TPLINK_ROUTER_PORT ||
            DEFAULT_ROUTER_PORT;

        const password =
            process.env.TPLINK_PASSWORD;


        if (!ip) {

            throw new Error(
                "TP-Link router IP not configured. " +
                "Use createRouterClient({ ip, port, password })"
            );

        }


        if (!password) {

            throw new Error(
                "TP-Link router password not configured. " +
                "Use createRouterClient({ ip, port, password })"
            );

        }


        defaultClient =
            createRouterClient({
                ip,
                port,
                password

            });

    }


    return defaultClient;

}


async function getConnectedDevices() {

    return getDefaultClient()
        .getConnectedDevices();

}


async function getWifiOnOffStatus() {

    return getDefaultClient()
        .getWifiOnOffStatus();

}


async function disableWifi(
    isEnabled,
    wifiType = 1
) {

    return getDefaultClient()
        .disableWifi(
            isEnabled,
            wifiType
        );

}


async function sleep(ms) {

    return getDefaultClient()
        .sleep(ms);

}


async function alert(
    message,
    soundPath = null
) {

    return getDefaultClient()
        .alert(
            message,
            soundPath
        );

}


// ============================================================
// EXPORTS
// ============================================================

module.exports = {

    TPLinkRouterClient,

    createRouterClient,

    getConnectedDevices,

    getWifiOnOffStatus,

    disableWifi,

    sleep,

    alert

};