'use strict';
// Registry of every form in the UP Forms ecosystem.
// To add a new form: create server/forms/<name>.js with the same exports as
// refund.js, register it here, and add its page under public/forms/<name>/.
const refund = require('./refund');

const FORMS = { [refund.type]: refund };

module.exports = { FORMS, getForm: type => FORMS[type] };
