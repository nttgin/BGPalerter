const chai = require("chai");
const ConnectorRIS = require("../src/connectors/connectorRIS").default;
const expect = chai.expect;

describe("Connectors", function () {

    describe("RIS next hop", function () {
        const getNextHops = (next_hop) => ConnectorRIS
            .transform({
                type: "ris_message",
                data: {
                    timestamp: 1766620800,
                    peer: "2001:db8::1",
                    peer_asn: "64500",
                    path: [64500, 64501],
                    announcements: [{next_hop, prefixes: ["2001:db8:1::/48"]}]
                }
            })
            .map(i => i.nextHop);

        it("single address", function () {
            expect(getNextHops("124.0.0.3")).to.eql(["124.0.0.3"]);
            expect(getNextHops("2001:db8::1")).to.eql(["2001:db8::1"]);
        });

        it("global and link-local addresses", function () {
            expect(getNextHops("2001:db8::1,fe80::1")).to.eql(["2001:db8::1"]);
        });

        it("invalid or missing", function () {
            expect(getNextHops("invalid")).to.eql([]);
            expect(getNextHops(undefined)).to.eql([]);
        });
    });
});
