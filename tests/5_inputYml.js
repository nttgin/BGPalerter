/*
 * 	BSD 3-Clause License
 *
 * Copyright (c) 2019, NTT Ltd.
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 *
 *  Redistributions of source code must retain the above copyright notice, this
 *   list of conditions and the following disclaimer.
 *
 *  Redistributions in binary form must reproduce the above copyright notice,
 *   this list of conditions and the following disclaimer in the documentation
 *   and/or other materials provided with the distribution.
 *
 *  Neither the name of the copyright holder nor the names of its
 *   contributors may be used to endorse or promote products derived from
 *   this software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

const chai = require("chai");
const fs = require("fs");
const yaml = require("js-yaml");
const expect = chai.expect;
const InputYml = require("../src/inputs/inputYml").default;
const volume = "volumetests/inputymltests/";
const fileA = "input.a.yml";
const fileB = "input.b.yml";

const rule = (asn, description = "test") => ({description, asn, ignoreMorespecifics: false});

const writeFile = (file, content) => {
    fs.writeFileSync(volume + file, yaml.dump(content));
};

describe("Input yml reload", function () {
    let input;
    let logs;
    let changes;

    const createInput = (files) => {
        logs = [];
        changes = 0;
        input = new InputYml({
            config: {
                environment: "test",
                volume,
                monitoredPrefixesFiles: files
            },
            logger: {
                log: (item) => logs.push(item)
            }
        });
        // Disable the automatic load scheduled by the constructor (it exits the process on errors), the tests load the files explicitly
        input.loadPrefixes = () => new Promise(() => {});
        input.onChange(() => changes++);
    };

    // Same as an edit of the file followed by the watcher event (without waiting for the 5 seconds debounce)
    const reload = () => {
        const originalSetTimeout = global.setTimeout;
        global.setTimeout = (fn, delay, ...args) => originalSetTimeout(fn, delay === 5000 ? 0 : delay, ...args);
        try {
            input._prefixFileWatcher();
        } finally {
            global.setTimeout = originalSetTimeout;
        }

        return new Promise(resolve => setTimeout(resolve, 100));
    };

    // Initial load, the change counter only counts the reloads
    const load = () =>
        input._loadPrefixes()
            .then(() => {
                input._change();
                changes = 0;
            });

    const loggedErrors = () => logs
        .filter(i => i.level === "error")
        .map(i => i.message.message || i.message);

    const asns = () => input.getMonitoredASns().map(i => i.asn.getValue());
    const prefixes = () => input.getMonitoredPrefixes().map(i => i.prefix);

    const expectNoUndefined = () => {
        expect(input.getMonitoredASns()).to.not.include(undefined);
        expect(input.getMonitoredPrefixes()).to.not.include(undefined);
    };

    beforeEach(function () {
        fs.mkdirSync(volume, {recursive: true});
    });

    afterEach(function () {
        input.stopWatching();
        fs.rmSync(volume, {recursive: true, force: true});
    });

    it("keeps the previous ASes and prefixes when the reloaded file is not valid", async function () {
        writeFile(fileA, {
            "10.0.0.0/24": rule(65001),
            options: {monitorASns: {65001: {group: "default"}, 65002: {group: "default"}}}
        });
        createInput([fileA]);
        await load();

        expect(asns()).to.eql([65001, 65002]);
        expect(prefixes()).to.eql(["10.0.0.0/24"]);

        writeFile(fileA, {
            "10.0.0.0/24": rule(65001),
            "10.1.0.0/24": rule(65003),
            options: {monitorASns: {abc: {group: "default"}}}
        });
        await reload();

        expect(loggedErrors()).to.eql(["Not valid AS number"]);
        expect(changes).to.equal(0);
        expect(asns()).to.eql([65001, 65002]);
        expect(prefixes()).to.eql(["10.0.0.0/24"]);
        expect(input.getMoreSpecificMatches("10.0.0.0/24").length).to.equal(1);
        expect(input.getMoreSpecificMatches("10.1.0.0/24").length).to.equal(0);

        writeFile(fileA, {
            "10.1.0.0/24": rule(65003),
            options: {monitorASns: {65003: {group: "default"}}}
        });
        await reload();

        expect(changes).to.equal(1);
        expect(asns()).to.eql([65003]);
        expect(prefixes()).to.eql(["10.1.0.0/24"]);
        expect(input.getMoreSpecificMatches("10.1.0.0/24").length).to.equal(1);
    });

    it("does not add undefined to the lists for an AS duplicated in two files", async function () {
        writeFile(fileA, {
            "10.0.0.0/24": rule(65001),
            options: {monitorASns: {65001: {group: "default"}}}
        });
        writeFile(fileB, {
            "10.1.0.0/24": rule(65002),
            options: {monitorASns: {65002: {group: "default"}}}
        });
        createInput([fileA, fileB]);
        await load();

        expect(asns()).to.eql([65001, 65002]);

        writeFile(fileB, {
            "10.1.0.0/24": rule(65002),
            options: {monitorASns: {65001: {group: "default"}, 65002: {group: "default"}}}
        });
        await reload();

        expect(loggedErrors()).to.eql(["Duplicate entry for monitored AS 65001"]);
        expect(changes).to.equal(0);
        expectNoUndefined();
        expect(asns()).to.eql([65001, 65002]);
        expect(prefixes().sort()).to.eql(["10.0.0.0/24", "10.1.0.0/24"]);
    });

    it("does not add undefined to the lists for a prefix duplicated in two files", async function () {
        writeFile(fileA, {
            "10.0.0.0/24": rule(65001),
            options: {monitorASns: {65001: {group: "default"}}}
        });
        writeFile(fileB, {
            "10.1.0.0/24": rule(65002)
        });
        createInput([fileA, fileB]);
        await load();

        expect(prefixes().sort()).to.eql(["10.0.0.0/24", "10.1.0.0/24"]);

        writeFile(fileB, {
            "10.0.0.0/24": rule(65002),
            "10.1.0.0/24": rule(65002)
        });
        await reload();

        expect(loggedErrors()).to.eql(["Duplicate entry for 10.0.0.0/24"]);
        expect(changes).to.equal(0);
        expectNoUndefined();
        expect(asns()).to.eql([65001]);
        expect(prefixes().sort()).to.eql(["10.0.0.0/24", "10.1.0.0/24"]);
        expect(input.getMoreSpecificMatches("10.1.0.0/24").length).to.equal(1);
    });

    it("rejects duplicated entries on the first load", async function () {
        writeFile(fileA, {
            "10.0.0.0/24": rule(65001),
            options: {monitorASns: {65001: {group: "default"}}}
        });
        writeFile(fileB, {
            "10.1.0.0/24": rule(65002),
            options: {monitorASns: {65001: {group: "default"}}}
        });
        createInput([fileA, fileB]);

        let error;
        try {
            await load();
        } catch (e) {
            error = e;
        }

        expect(error.message).to.equal("Duplicate entry for monitored AS 65001");
        expect(input.getMonitoredASns()).to.eql([]);
        expect(input.getMonitoredPrefixes()).to.eql([]);
    });
});
