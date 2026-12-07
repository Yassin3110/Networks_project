(function () {
  // label for file to be used later
  const name = 'pipe'

  const FIELDS = ['type', 'id', 'from', 'to', 'group', 'timestamp', 'text']

  function escapeField(value) {
    // return the escaped string
    value = value.replaceAll('\\','\\\\');
    value = value.replaceAll('|','\\|');
    value = value.replaceAll('\n' , '\\n');

    return value;

  }


  function encode ( message)
  {
      const parts = []

      for (const field of FIELDS) { 
           const value = message[field]; 
           if(value === undefined || value === null)
           {
              parts.push('');
           }
          else
          {
              parts.push(escapeField(String(value)))
          }


      }
      return parts.join('|')
  }

  // Line -> message object, or null if the line is broken.
  function decode(text) {
    if (typeof text !== 'string') {
      return null;
    }

    const parts = [];
    let current = '';

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];

      if (ch === '\\') {
        const next = text[i + 1];
        if (next === 'n') {
          current += '\n';
        } else if (next === '\\' || next === '|') {
          current += next;
        } else {
          return null;
        }
        i++;
      } else if (ch === '|') {
        parts.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    parts.push(current);

    if (parts.length !== FIELDS.length) {
      return null;
    }

    const message = {};
    for (let i = 0; i < FIELDS.length; i++) {
      if (parts[i] !== '') {
        message[FIELDS[i]] = parts[i];
      }
    }

    if (message.timestamp !== undefined) {
      message.timestamp = Number(message.timestamp);
      if (Number.isNaN(message.timestamp)) {
        return null;
      }
    }
    return message;
  }



  const PipeProtocol = { name, encode, decode };
  if (typeof module !== 'undefined') {
    module.exports = PipeProtocol;
  } else {
    window.PipeProtocol = PipeProtocol;
  }
})();
