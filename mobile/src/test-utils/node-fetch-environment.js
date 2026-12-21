// A Node test environment that keeps Node's own fetch, FormData and Blob before the React Native and
// Expo test setup replaces them with stubs. Only the opt-in live server test uses it.
const { TestEnvironment } = require('jest-environment-node');

class NodeFetchEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.global.nodeFetch = { fetch: this.global.fetch, FormData: this.global.FormData, Blob: this.global.Blob };
  }
}

module.exports = NodeFetchEnvironment;
