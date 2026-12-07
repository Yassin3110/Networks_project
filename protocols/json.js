(function () {
  const name = 'json'


  function encode(message) {
    return JSON.stringify(message);
  }

  function decode(text) {
    try {
      const value = JSON.parse(text);
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        return value;
      }
      return null;
    } catch (err) {
      return null;
    }
  }

  const JsonProtocol = { name, encode, decode };
  if (typeof module !== 'undefined') {
    module.exports = JsonProtocol;
  } else {
    window.JsonProtocol = JsonProtocol;
  }
})();
