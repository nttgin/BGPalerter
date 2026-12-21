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
const expect = chai.expect;

const {AS} = require("../src/model");
const ConnectorRIS = require("../src/connectors/connectorRIS").default;
const ConnectorTest = require("../src/connectors/connectorTest").default;
const ConnectorFullThrottle = require("../src/connectors/connectorFullThrottle").default;
const RpkiUtils = require("../src/utils/rpkiUtils").default;
const MonitorRPKI = require("../src/monitors/monitorRPKI").default;
const MonitorHijack = require("../src/monitors/monitorHijack").default;

const makeRisMessage = (prefix, path, peer = "192.0.2.1") => ({
    type: "ris_message",
    data: {
        announcements: [{
            prefixes: [prefix],
            next_hop: "192.0.2.2"
        }],
        peer,
        peer_asn: "64496",
        path,
        timestamp: 1700000000
    }
});

const createRpkiUtils = () => new RpkiUtils({
    config: {
        volume: "tests/rpki_tests/",
        rpki: {
            vrpFile: "vrp.correct.json"
        }
    },
    logger: {log: () => {}},
    clientId: "test",
    version: "0.0.1"
});

describe("Single-AS AS_SET handling", function () {

    describe("AS model", function () {
        it("distinguishes a single-AS AS_SET from a normal AS and caches them separately", function () {
            const normal = new AS(64500);
            const fromArray = new AS([64500]);
            const singleSet = new AS([64500], true);
            const singleSetAgain = new AS([64500], true);
            const multiSet = new AS([64500, 64510], true);
            const multiSetImplicit = new AS([64500, 64510]);

            expect(normal.isASset()).to.equal(false);
            expect(fromArray.isASset()).to.equal(false);
            expect(fromArray).to.equal(normal);

            expect(singleSet.isASset()).to.equal(true);
            expect(singleSet).to.not.equal(normal);
            expect(singleSetAgain).to.equal(singleSet);

            expect(multiSet.isASset()).to.equal(true);
            expect(multiSetImplicit.isASset()).to.equal(true);
            expect(multiSetImplicit).to.equal(multiSet);
        });
    });

    describe("Connector path parsing", function () {
        const connectors = [
            ["ConnectorRIS", ConnectorRIS],
            ["ConnectorTest", ConnectorTest],
            ["ConnectorFullThrottle", ConnectorFullThrottle]
        ];

        connectors.forEach(([name, ConnectorClass]) => {
            it(`${name} marks single-AS and multi-AS AS_SET origins`, function () {
                const normalMsg = ConnectorClass.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, 1234]))[0];
                const singleSetMsg = ConnectorClass.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234]]))[0];
                const multiSetMsg = ConnectorClass.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234, 64510]]))[0];

                expect(normalMsg.originAS.isASset()).to.equal(false);
                expect(singleSetMsg.originAS.isASset()).to.equal(true);
                expect(multiSetMsg.originAS.isASset()).to.equal(true);
                expect(singleSetMsg.originAS).to.not.equal(normalMsg.originAS);
            });
        });
    });

    describe("RPKI validation", function () {
        let rpki;

        beforeEach(function () {
            rpki = createRpkiUtils();
        });

        afterEach(function () {
            rpki.stopWatching();
        });

        it("marks single-AS AS_SET and multi-AS AS_SET as RPKI invalid while normal origin stays valid", async function () {
            const normalOrigin = new AS(1234);
            const singleSetOrigin = new AS([1234], true);
            const multiSetOrigin = new AS([1234, 64510], true);

            const results = await rpki.validateBatch([
                {prefix: "82.112.100.0/24", origin: normalOrigin},
                {prefix: "82.112.100.0/24", origin: singleSetOrigin},
                {prefix: "82.112.100.0/24", origin: multiSetOrigin}
            ]);

            expect(results[0].valid).to.equal(true);
            expect(results[1].valid).to.equal(false);
            expect(results[1].covering).to.have.lengthOf(1);
            expect(results[2].valid).to.equal(false);
            expect(results[2].covering).to.have.lengthOf(1);
        });

        it("does not mix normal origin and single-AS AS_SET in the same validation queue batch", function (done) {
            const normalMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, 1234]))[0];
            const singleSetMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234]]))[0];
            const outcomes = [];

            const record = (label) => (result) => {
                outcomes.push({label, valid: result.valid, isASset: result.origin.isASset()});
                if (outcomes.length === 4) {
                    try {
                        expect(outcomes.filter(o => o.label === "normal").every(o => o.valid === true && !o.isASset)).to.equal(true);
                        expect(outcomes.filter(o => o.label === "singleSet").every(o => o.valid === false && o.isASset)).to.equal(true);
                        done();
                    } catch (err) {
                        done(err);
                    }
                }
            };

            // Batch 1: normal first, then single-AS AS_SET
            rpki.addToValidationQueue(normalMsg, {}, record("normal"));
            rpki.addToValidationQueue(singleSetMsg, {}, record("singleSet"));
            rpki._validateQueue();

            // Batch 2: single-AS AS_SET first, then normal
            rpki.addToValidationQueue(singleSetMsg, {}, record("singleSet"));
            rpki.addToValidationQueue(normalMsg, {}, record("normal"));
            rpki._validateQueue();
        });
    });

    describe("MonitorRPKI and MonitorHijack", function () {
        let rpki;

        beforeEach(function () {
            rpki = createRpkiUtils();
        });

        afterEach(function () {
            rpki.stopWatching();
        });

        const createEnv = (rpkiInstance, published) => ({
            config: {
                notificationIntervalSeconds: 60,
                checkFadeOffGroupsSeconds: 3600,
                fadeOffSeconds: 360,
                alertOnlyOnce: false,
                persistStatus: false
            },
            pubSub: {
                publish: (channel, alert) => published.push({channel, alert})
            },
            logger: {log: () => {}},
            rpki: rpkiInstance,
            storage: {
                get: () => Promise.resolve(null),
                set: () => Promise.resolve()
            },
            clientId: "test",
            version: "0.0.1"
        });

        const createInput = (prefixes) => ({
            onChange: () => {},
            getMonitoredASns: () => [],
            getMonitoredPrefixes: () => prefixes,
            getMoreSpecificMatches: (prefix) => prefixes.filter(p => p.prefix === prefix)
        });

        it("MonitorRPKI alerts on single-AS and multi-AS AS_SET but not on normal origin", function (done) {
            const published = [];
            const rule = {
                prefix: "82.112.100.0/24",
                asn: new AS(1234),
                description: "test prefix",
                ignore: false,
                ignoreMorespecifics: false,
                group: ["default"],
                includeMonitors: [],
                excludeMonitors: []
            };
            const monitor = new MonitorRPKI("rpki-monitor", "rpki", {thresholdMinPeers: 1}, createEnv(rpki, published), createInput([rule]));

            const normalMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, 1234]))[0];
            const singleSetMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234]]))[0];
            const multiSetMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234, 64510]]))[0];

            monitor.monitor(normalMsg);
            monitor.monitor(singleSetMsg);
            monitor.monitor(multiSetMsg);
            rpki._validateQueue();

            setTimeout(() => {
                try {
                    expect(published).to.have.lengthOf(2);
                    expect(published[0].alert.message).to.include("82.112.100.0/24 announced by AS1234 is not RPKI valid");
                    expect(published[1].alert.message).to.include("82.112.100.0/24 announced by AS1234, and AS64510 is not RPKI valid");
                    done();
                } catch (err) {
                    done(err);
                }
            }, 100);
        });

        it("MonitorHijack does not suppress single-AS AS_SET as RPKI valid", function (done) {
            const published = [];
            const rule = {
                prefix: "82.112.100.0/24",
                asn: new AS(65000),
                description: "expected origin AS65000",
                ignore: false,
                ignoreMorespecifics: false,
                group: ["default"],
                includeMonitors: [],
                excludeMonitors: []
            };
            const monitor = new MonitorHijack("basic-hijack-detection", "hijack", {thresholdMinPeers: 1}, createEnv(rpki, published), createInput([rule]));

            const normalMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, 1234]))[0];
            const singleSetMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234]]))[0];

            monitor.monitor(normalMsg);
            monitor.monitor(singleSetMsg);
            rpki._validateQueue();

            setTimeout(() => {
                try {
                    expect(published).to.have.lengthOf(1);
                    expect(published[0].alert.id).to.equal("set-1234-82.112.100.0/24");
                    expect(published[0].alert.message).to.include("82.112.100.0/24 (expected origin AS65000) is announced by AS1234 instead of AS65000");
                    done();
                } catch (err) {
                    done(err);
                }
            }, 100);
        });

        it("MonitorRPKI does not suppress a normal origin alert after a single-AS AS_SET alert", function (done) {
            const published = [];
            const rule = {
                prefix: "82.112.100.0/24",
                asn: new AS(1234),
                description: "test prefix",
                ignore: false,
                ignoreMorespecifics: false,
                group: ["default"],
                includeMonitors: [],
                excludeMonitors: []
            };
            const monitor = new MonitorRPKI("rpki-monitor", "rpki", {thresholdMinPeers: 1}, createEnv(rpki, published), createInput([rule]));

            const singleSetMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234]]))[0];
            const normalMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, 1234]))[0];

            monitor.monitor(singleSetMsg);
            rpki._validateQueue();

            setTimeout(() => {
                try {
                    expect(published).to.have.lengthOf(1);
                    expect(published[0].alert.id).to.equal("a82_112_100_0_24-set-1234-false");

                    // Simulate ROA misconfiguration making normal AS1234 invalid
                    rpki.rpki.empty();
                    rpki.rpki.setVRPs([{asn: 9999, prefix: "82.112.100.0/24", maxLength: 24}]);

                    monitor.monitor(normalMsg);
                    rpki._validateQueue();

                    setTimeout(() => {
                        try {
                            expect(published).to.have.lengthOf(2);
                            expect(published[1].alert.id).to.equal("a82_112_100_0_24-1234-false");
                            done();
                        } catch (err) {
                            done(err);
                        }
                    }, 100);
                } catch (err) {
                    done(err);
                }
            }, 100);
        });

        it("MonitorHijack does not suppress a normal origin alert after a single-AS AS_SET alert", function (done) {
            const published = [];
            const rule = {
                prefix: "82.112.100.0/24",
                asn: new AS(65000),
                description: "expected origin AS65000",
                ignore: false,
                ignoreMorespecifics: false,
                group: ["default"],
                includeMonitors: [],
                excludeMonitors: []
            };
            const monitor = new MonitorHijack("basic-hijack-detection", "hijack", {thresholdMinPeers: 1}, createEnv(rpki, published), createInput([rule]));

            const singleSetMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, [1234]]))[0];
            const normalMsg = ConnectorRIS.transform(makeRisMessage("82.112.100.0/24", [64496, 64497, 1234]))[0];

            monitor.monitor(singleSetMsg);
            rpki._validateQueue();

            setTimeout(() => {
                try {
                    expect(published).to.have.lengthOf(1);
                    expect(published[0].alert.id).to.equal("set-1234-82.112.100.0/24");

                    // Simulate ROA change making normal AS1234 invalid too
                    rpki.rpki.empty();
                    rpki.rpki.setVRPs([{asn: 9999, prefix: "82.112.100.0/24", maxLength: 24}]);

                    monitor.monitor(normalMsg);
                    rpki._validateQueue();

                    setTimeout(() => {
                        try {
                            expect(published).to.have.lengthOf(2);
                            expect(published[1].alert.id).to.equal("1234-82.112.100.0/24");
                            done();
                        } catch (err) {
                            done(err);
                        }
                    }, 100);
                } catch (err) {
                    done(err);
                }
            }, 100);
        });
    });
});
