const chai = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const generatePrefixes = require("../../src/generatePrefixesList");
const InputYml = require("../../src/inputs/inputYml").default;

const expect = chai.expect;

describe("Neighbor options", function () {

    it("retrieve keeps the upstreams and downstreams keys as they were", function (done) {
        const volume = fs.mkdtempSync(path.join(os.tmpdir(), "bgpalerter-"));
        fs.writeFileSync(path.join(volume, "prefixes.yml"), [
            "options:",
            "  monitorASns:",
            "    '1':",
            "      group: noc",
            "    '2':",
            "      group: noc",
            "      upstreams: [3]",
            "    '4':",
            "      group: noc",
            "      upstreams: []"
        ].join("\n"));

        const input = new InputYml({
            config: {volume: volume + path.sep, monitoredPrefixesFiles: ["prefixes.yml"]},
            logger: {log: () => {}},
            storage: {}
        });

        input.onChange(() => {});
        input.loadPrefixes()
            .then(() => input.retrieve())
            .then(({options: {monitorASns}}) => {
                expect(monitorASns["1"]).to.deep.equal({group: ["noc"]});
                expect(monitorASns["2"]).to.deep.equal({group: ["noc"], upstreams: [3]});
                expect(monitorASns["4"]).to.deep.equal({group: ["noc"], upstreams: []});
                done();
            })
            .catch(done);
    });
});

describe("Neighbor options in generated files", function () {

    it("generate does not write the keys of the monitoring that was not requested", function (done) {
        generatePrefixes({
            asnList: ["3333"],
            monitoredASes: ["3333"],
            exclude: [],
            excludeDelegated: true,
            historical: true,
            upstreams: true,
            downstreams: false,
            logger: () => {}
        })
            .then(({options: {monitorASns}}) => {
                expect(monitorASns["3333"]).to.have.property("upstreams");
                expect(monitorASns["3333"]).to.not.have.property("downstreams");
                done();
            })
            .catch(done);
    }).timeout(120000);
});
