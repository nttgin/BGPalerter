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

const net = require("net");
const chai = require("chai");
const expect = chai.expect;
const WebSocket = require("../src/utils/WebSocket").default;

describe("WebSocket client", function () {

    it("reconnects when the opening handshake times out", function (done) {
        const sockets = [];
        const errors = [];
        let client;

        // Accepts the TCP connection but never answers the upgrade request
        const server = net.createServer(socket => {
            sockets.push(socket);
            socket.on("error", () => {});

            if (sockets.length === 2) {
                try {
                    expect(errors).to.include("connection timed out");
                    done();
                } catch (error) {
                    done(error);
                } finally {
                    client.disconnect();
                    sockets.forEach(s => s.destroy());
                    server.close();
                }
            }
        });

        server.listen(0, "127.0.0.1", () => {
            client = new WebSocket(`ws://127.0.0.1:${server.address().port}/`, {});
            client.connectionDelay = 0;
            client.reconnectSeconds = 100;
            client.openConnectionTimeoutSeconds = 500; // Milliseconds
            client.on("error", error => errors.push(error.message));
            client.connect();
        });
    }).timeout(10000);
});
