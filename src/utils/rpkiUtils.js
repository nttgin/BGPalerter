import RpkiValidator from "rpki-validator";
import fs from "fs";
import axiosEnrich from "./axiosEnrich";
import axios from "redaxios";
import moment from "moment";
import fingerprint from "object-fingerprint";

export default class RpkiUtils {
    constructor(env) {
        this.config = env.config;
        this.params = this.config.rpki || {};
        this.clientId = env.clientId || "";
        this.logger = env.logger;
        this.userAgent = `${this.clientId}/${env.version}`;
        const defaultMarkDataAsStaleAfterMinutes = 120;
        const providers = [...RpkiValidator.providers, "api"];

        if (this.params?.preCacheROAs === false) {
            throw new Error("The preCacheROAs parameter is not supported anymore");
        }

        if (this.params.url || this.params.vrpProvider === "api") {
            this.params.vrpProvider = "api";
            if (!this.params.url) {
                this.params.vrpProvider = providers[0];
                this.params.url = null;
                this.logger.log({
                    level: "error",
                    message: "No url provided for the vrps api. Using default vrpProvider."
                });
            }
        }

        if (this.params.vrpFile) {
            this.params.vrpProvider = "external";
            this.params.refreshVrpListMinutes = null;
        } else {
            if (!this.params.vrpProvider) {
                this.params.vrpProvider = providers[0];
            } else if (!providers.includes(this.params.vrpProvider)) {
                this.params.vrpProvider = providers[0];
                this.logger.log({
                    level: "error",
                    message: "The specified vrpProvider is not valid. Using default vrpProvider."
                });
            }
            this.params.refreshVrpListMinutes = Math.max(this.params.refreshVrpListMinutes || 0, 1);
        }

        if (this.params.markDataAsStaleAfterMinutes !== undefined) {
            if (this.params.markDataAsStaleAfterMinutes <= this.params.refreshVrpListMinutes) {
                this.logger.log({
                    level: "error",
                    message: `The specified markDataAsStaleAfterMinutes cannot be <= of refreshVrpListMinutes (${defaultMarkDataAsStaleAfterMinutes} minutes will be used).`
                });
                this.params.markDataAsStaleAfterMinutes = defaultMarkDataAsStaleAfterMinutes;
            }
        }

        this.status = {
            data: true,
            stale: false,
            provider: this.params.vrpProvider
        };

        this._loadRpkiValidator();

        if (this.params.markDataAsStaleAfterMinutes > 0) {
            this._markAsStale();
            setInterval(this._markAsStale, this.params.markDataAsStaleAfterMinutes * 60 * 1000);
        }

        this.queue = [];
        setInterval(this._validateQueue, 500); // Periodically validate prefixes-origin pairs
    };

    _loadRpkiValidatorFromVrpProvider = () => {

        if (!this.rpki) {
            const rpkiValidatorOptions = {
                defaultRpkiApi: null,
                connector: this.params.vrpProvider,
                clientId: this.clientId,
                advancedStatsRefreshRateMinutes: this.params.advancedStatsRefreshRateMinutes ?? 120,
                axios: axiosEnrich(axios, this.userAgent)
            };

            if (this.params.url) {
                rpkiValidatorOptions.url = this.params.url;
            }
            this.rpki = new RpkiValidator(rpkiValidatorOptions);

            this._preCache();
        }
    };

    _watchVrpFile = (vrpFile) => {
        this._watchedVrpFile = vrpFile;

        this._vrpFileWatcher = () => { // Watch the external file to refresh the list
            if (this.watchFileTimer) {
                clearTimeout(this.watchFileTimer);
            }
            this.watchFileTimer = setTimeout(() => {
                this.logger.log({
                    level: "info",
                    message: "VRPs reloaded due to file change."
                });
                this._loadRpkiValidatorFromVrpFile(vrpFile);
            }, 3000);
        };

        fs.watchFile(vrpFile, this._vrpFileWatcher);
    };

    stopWatching = () => {
        if (this._watchedVrpFile && this._vrpFileWatcher) {
            fs.unwatchFile(this._watchedVrpFile, this._vrpFileWatcher);
            this._watchedVrpFile = null;
            this._vrpFileWatcher = null;
        }
    };

    _loadRpkiValidatorFromVrpFile = (vrpFile) => {

        if (fs.existsSync(vrpFile)) {
            try {
                let vrps = JSON.parse(fs.readFileSync(vrpFile, "utf8"));

                if (vrps) {
                    if (vrps.roas && vrps.roas.length) {
                        vrps = vrps.roas;
                    }
                    if (vrps.length > 0) {

                        if (this.rpki) {
                            this.rpki.empty();
                        } else {
                            this.rpki = new RpkiValidator({
                                defaultRpkiApi: null,
                                connector: "external",
                                clientId: this.clientId
                            });
                        }

                        this.rpki.setVRPs(vrps);
                        this._preCache();

                    } else {
                        this.logger.log({
                            level: "error",
                            message: "The provided VRPs file is empty. Using default vrpProvider."
                        });
                    }
                }

            } catch (error) {
                this.logger.log({
                    level: "error",
                    message: "The provided VRPs file cannot be parsed. Using default vrpProvider."
                });
            }
        } else {
            this.logger.log({
                level: "error",
                message: "The provided VRPs file cannot be found. Using default vrpProvider."
            });
        }

        return this._loadRpkiValidatorFromVrpProvider();
    };

    _loadRpkiValidator = () => {
        if (!!this.params.vrpFile) {
            const vrpFile = this.config.volume + this.params.vrpFile;
            this._loadRpkiValidatorFromVrpFile(vrpFile);
            this._watchVrpFile(vrpFile);
        } else {
            this._loadRpkiValidatorFromVrpProvider();
        }
    };

    _preCache = () => {
        return this.rpki
            .preCache(this.params.refreshVrpListMinutes)
            .then(data => {
                this.status.data = true;

                return data;
            })
            .catch(() => {
                if (!this._cannotDownloadErrorOnce) {
                    this.logger.log({
                        level: "error",
                        message: "The VRP list cannot be downloaded."
                    });
                }
                this._cannotDownloadErrorOnce = true;
            });
    };

    _validateQueue = () => {
        const batch = {};

        for (let {message, matchedRule, callback} of this.queue) {
            const key = `${message.originAS.getId()}-${message.originAS.isASset()}-${message.prefix}`;
            batch[key] = batch[key] || [];
            batch[key].push({message, matchedRule, callback});
        }
        this.queue = [];

        this.validateBatch(Object
            .values(batch)
            .map((elements) => {
                const {message} = elements[0];
                return {
                    prefix: message.prefix,
                    origin: message.originAS
                };
            }))
            .then((results = []) => {
                for (let result of results) {
                    const key = `${result.origin.getId()}-${result.origin.isASset()}-${result.prefix}`;
                    for (let {message, matchedRule, callback} of batch[key]) {
                        callback(result, message, matchedRule);
                    }
                }
            })
            .catch(error => {
                this.logger.log({
                    level: "error",
                    message: error
                });
            });
    };

    addToValidationQueue = (message, matchedRule, callback) => {
        if (message.originAS && message.prefix) {
            this.queue.push({message, matchedRule, callback});
        }
    };

    validate = (prefix, origin) => {
        return this.validateBatch([{prefix, origin}])
            .then(results => results[0]);
    };

    validateBatch = (batch) => {
        return this._preCache()
            .then(() => {
                return Promise.all(batch
                    .map(({prefix, origin}) => {

                        return this.rpki.validate(prefix, [origin.getValue()].flat()?.[0], true) // Validate first origin
                            .then(result => {

                                if (origin.isASset()) { // AS SET are always invalid

                                    return {
                                        valid: false,
                                        covering: result?.covering ?? [],
                                        prefix,
                                        origin
                                    };
                                } else if (result) {

                                    return {
                                        ...result,
                                        prefix,
                                        origin
                                    };
                                } else {

                                    return {
                                        valid: null,
                                        covering: [],
                                        prefix,
                                        origin
                                    };
                                }
                            });
                    }))
                    .catch(error => {
                        this.logger.log({
                            level: "error",
                            message: "RPKI validation failed due to:" + error
                        });
                    });
            });
    };

    getVRPs = () => {
        return this.rpki.toArray();
    };

    getMetadata = () => {
        return this.rpki.getMetadata();
    };

    getStatus = () => {
        return this.status;
    };

    _markAsStale = () => {
        const digest = fingerprint(this.getVRPs());

        if (this.oldDigest) {
            const stale = this.oldDigest === digest;

            if (this.status.stale !== stale) {
                if (stale) {
                    this.logger.log({
                        level: "error",
                        message: "The VRP file is stale"
                    });
                } else {
                    this.logger.log({
                        level: "info",
                        message: "The VRP file is back to normal"
                    });
                }
            }

            this.status.stale = stale;
        }

        this.oldDigest = digest;
    };

    getExpiringElements = (vrp, expires) => {
        return this.rpki.getExpiringElements(vrp, expires, moment.utc().unix());
    };

}