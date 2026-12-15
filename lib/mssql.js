// Copyright IBM Corp. 2013,2019. All Rights Reserved.
// Node module: loopback-connector-mssql
// This file is licensed under the MIT License.
// License text available at https://opensource.org/licenses/MIT

'use strict';
const g = require('strong-globalize')();

/*! Module dependencies */
const mssql = require('mssql');
const SqlConnector = require('loopback-connector').SqlConnector;
const ParameterizedSQL = SqlConnector.ParameterizedSQL;
const util = require('util');
const debug = require('debug')('loopback:connector:mssql');
let LoopBackContext;
try {
  LoopBackContext = require('loopback-context');
} catch (err) {
}

mssql.map.register(Number, mssql.BigInt);

const name = 'mssql';

exports.name = name;
// Exposed for unit tests of prototype methods that need no live data source.
exports.MsSQL = MsSQL;
exports.initialize = function initializeSchema(dataSource, callback) {
  const settings = dataSource.settings || {};
  debug('Settings: %j', settings);
  const driver = new MsSQL(settings);
  dataSource.connector = driver;
  dataSource.connector.dataSource = dataSource;
  dataSource.connector.tableNameID = dataSource.settings.tableNameID;

  if (settings.lazyConnect) {
    process.nextTick(function() {
      callback();
    });
  } else {
    driver.connect(function(err, connection) {
      dataSource.client = connection;
      callback && callback(err, connection);
    });
  }
};

function MsSQL(settings) {
  MsSQL.super_.call(this, name, settings);
  // this.name = name;
  // this.settings = settings || {};
  this.settings.server = this.settings.host || this.settings.hostname;
  this.settings.user = this.settings.user || this.settings.username;
  // use url to override settings if url provided
  this.connConfig = this.settings.url || this.settings;
  this._models = {};
  this._idxNames = {};
}

util.inherits(MsSQL, SqlConnector);

MsSQL.newline = '\r\n';

/*!
 * This is a workaround to the limitation that 'msssql' driver doesn't support
 * parameterized SQL execution
 * @param {String} sql The SQL string with parameters as (?)
 * @param {*[]) params An array of parameter values
 * @returns {*} The fulfilled SQL string
 */
function format(sql, params) {
  if (Array.isArray(params)) {
    let count = 0;
    let index = -1;
    while (count < params.length) {
      index = sql.indexOf('(?)');
      if (index === -1) {
        return sql;
      }
      sql = sql.substring(0, index) + escape(params[count]) +
        sql.substring(index + 3);
      count++;
    }
  }
  return sql;
}

MsSQL.prototype.execute = function(sql, params, options, callback) {
  const lbc = LoopBackContext && LoopBackContext.getCurrentContext && LoopBackContext.getCurrentContext();
  if (typeof params === 'function' && options === undefined &&
    callback === undefined) {
    // execute(sql, callback)
    options = {};
    callback = params;
    params = [];
  } else if (typeof options === 'function' && callback === undefined) {
    // execute(sql, params, callback)
    callback = options;
    options = {};
  }
  params = params || [];
  options = options || {};
  if (typeof callback === 'function' && lbc && lbc.bind) {
    callback = lbc.bind(callback);
  }
  return SqlConnector.prototype.execute.call(this, sql, params, options, callback);
};

MsSQL.prototype.connect = function(callback) {
  const self = this;
  if (self.client) {
    return process.nextTick(callback);
  }
  const connection = new mssql.ConnectionPool(this.connConfig, function(err) {
    if (err) {
      debug('Connection error: ', err);
      return callback(err);
    }
    debug('Connection established: ', self.settings.server);
    connection.on('error', err => {
      debug('error: %j', err);
    });
    self.client = connection;
    callback(err, connection);
  });
};

function parameterizedSQL(sql) {
  let count = 0;
  let index = -1;
  while (true) {
    index = sql.indexOf('(?)');
    if (index === -1) {
      break;
    }
    count++;
    sql = sql.substring(0, index) + ('@param' + count) +
      sql.substring(index + 3);
  }
  return sql;
}

MsSQL.prototype.executeSQL = function(sql, params, options, callback) {
  debug('SQL: %s Parameters: %j', sql, params);

  // A NaN written to a Number property (see writtenValues) would be saved as NULL, and the driver refuses Infinity with
  // an unclear protocol error. Refuse both here. Any other NaN is bound as NULL, as before: a filter on it matches no row.
  const badIndex = Array.isArray(params) ? params.findIndex(isRefusedParameter) : -1;
  if (badIndex !== -1) {
    const bad = params[badIndex];
    const err = new Error('loopback-connector-mssql: parameter ' + (badIndex + 1) + ' is ' +
      (bad instanceof RefusedNumber ? bad.value : bad) + ', which is not a number SQL Server can store. SQL: ' + sql);
    // Keep the callback async, as on the driver path.
    setImmediate(function() {
      callback && callback(err);
    });
    return;
  }

  // Convert (?) to @paramX
  sql = parameterizedSQL(sql);

  let connection = this.client;

  const transaction = options.transaction;
  if (transaction && transaction.connector === this) {
    if (transaction.connection) {
      debug('Execute SQL in a transaction');
      connection = transaction.connection;
    } else {
      // The transaction was already committed or rolled back. The statement runs on the pool as before, so no
      // caller breaks, but it is committed on its own and not as part of the transaction the caller may believe
      // it is in (PRV-7808). Warn so such call sites can be found in the logs and fixed.
      g.warn('loopback-connector-mssql: statement issued with an ended transaction (%s) runs outside it, ' +
        'on the pool, and is committed on its own. SQL: %s. If the transaction ended on purpose, delete ' +
        '`options.transaction` after commit or rollback before issuing more statements. If it ended ' +
        'unexpectedly, the flow must stop instead of continuing to write.', transaction.id, sql.slice(0, 200));
    }
  }
  const innerCB = function(err, data) {
    debug('Result: %j %j', err, data);
    if (data) {
      data = data.recordset;
    }
    callback && callback(err, data);
  };

  const request = new mssql.Request(connection);
  // Allow multiple result sets
  if (options.multipleResultSets) {
    request.multiple = true;
  }

  if (Array.isArray(params) && params.length > 0) {
    for (let i = 0, n = params.length; i < n; i++) {
      const value = withoutFloatNoise(params[i]);
      // The type follows the original value: a fraction rounded to 3 stays a Float, so (?) / 2 still gives 1.5.
      if (typeof params[i] === 'number' && !Number.isInteger(params[i])) {
        // 64-bit, as JavaScript holds it: a 32-bit Real turns 131072.01 into 131072.015625.
        request.input('param' + (i + 1), mssql.Float, value);
      } else if (typeof value === 'number' && isBigInt(value)) {
        request.input('param' + (i + 1), mssql.BigInt, value);
      } else {
        request.input('param' + (i + 1), value);
      }
    }
  }

  // request.verbose = true;
  request.query(sql, innerCB);
};

// A double round-trips every decimal of up to 15 significant digits, so rounding a fraction to 15 digits keeps the
// value and drops the noise of JS maths: 0.1 + 0.2 becomes 0.3, and 1.15 * 100 becomes 115.
function withoutFloatNoise(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Number.isInteger(value)) {
    return value;
  }
  return Number(value.toPrecision(15));
}

// A NaN written to a Number property. executeSQL refuses it, where the driver would store NULL.
class RefusedNumber {
  constructor(value) {
    this.value = value;
  }
}

function isRefusedParameter(value) {
  return value instanceof RefusedNumber || value === Infinity || value === -Infinity;
}

// Writes round a fraction to the scale its model declares for the column, half away from zero on the decimal value:
// SQL Server would convert the binary value instead, so 1.005 would be stored as 1.00 and not 1.01.
MsSQL.prototype._buildFieldsForKeys = function(model, data, keys, excludeIds) {
  const props = this.getModelDefinition(model).properties;
  return SqlConnector.prototype._buildFieldsForKeys.call(this, model, writtenValues(props, data, keys), keys,
    excludeIds);
};

function writtenValues(props, data, keys) {
  let written = data;
  for (const key of keys) {
    const value = writtenValue(props[key], data[key]);
    if (Object.is(value, data[key])) {
      continue;
    }
    if (written === data) {
      written = Object.assign({}, data);
    }
    written[key] = value;
  }
  return written;
}

function writtenValue(prop, value) {
  if (!prop || prop.type !== Number || typeof value !== 'number') {
    return value;
  }
  if (Number.isNaN(value)) {
    return new RefusedNumber(value);
  }
  if (!Number.isFinite(value) || Number.isInteger(value)) {
    return value;
  }
  const scale = columnScale(prop);
  return scale === undefined ? value : roundToScale(value, scale);
}

const WHOLE_NUMBER_TYPES = ['int', 'integer', 'bigint', 'smallint', 'tinyint'];
const DECIMAL_TYPES = ['decimal', 'dec', 'numeric'];
const MONEY_TYPES = ['money', 'smallmoney'];
const MONEY_SCALE = 4;
// Up to 24 bits of mantissa, SQL Server stores a FLOAT(n) as REAL.
const REAL_FLOAT_MAX_BITS = 24;

const UNREADABLE_TYPE = {name: '', args: undefined};

// Reads an `mssql.dataType` such as `decimal(16, 2)`, `[real]` or `int NULL` into its lower-case name and its
// arguments (undefined when it has no parentheses). Parentheses that are not closed or hold anything but whole
// numbers make the type unreadable, so it is neither rounded nor read from dataPrecision and dataScale.
function parseColumnType(dataType) {
  const match = /^\[?(\w+)\]?\s*(?:\(([^)]*)(\))?)?/.exec(String(dataType || '').trim());
  if (!match) {
    return UNREADABLE_TYPE;
  }
  const name = match[1].toLowerCase();
  if (match[2] === undefined) {
    return {name, args: undefined};
  }
  const parts = match[2].split(',').map((part) => part.trim());
  if (match[3] === undefined || !parts.every((part) => /^\d+$/.test(part))) {
    return UNREADABLE_TYPE;
  }
  return {name, args: parts.map(Number)};
}

// REAL, or FLOAT(n) with n up to 24. A bare `float` takes n from dataLength or the property's length, as
// columnDataType() does when it creates the column.
function isRealColumn(prop) {
  const settings = prop.mssql || {};
  const {name, args} = parseColumnType(settings.dataType);
  if (name === 'real') {
    return true;
  }
  if (name !== 'float') {
    return false;
  }
  if (args === undefined) {
    const bits = settings.dataLength || prop.length;
    return Number.isInteger(bits) && bits <= REAL_FLOAT_MAX_BITS;
  }
  return args.length === 1 && args[0] <= REAL_FLOAT_MAX_BITS;
}

// The number of decimals of the column, from the property's `mssql` settings, only when they state it: DECIMAL/NUMERIC
// (see decimalScale), MONEY/SMALLMONEY (4) and the INT types (0). Production tables come from migrations, not from
// these settings, so anything unclear gives undefined and the value is not rounded: guessing a scale of 0 for a
// decimal(16,2) column would drop its cents.
function columnScale(prop) {
  const settings = prop.mssql || {};
  const {name, args} = parseColumnType(settings.dataType);
  if (MONEY_TYPES.includes(name)) {
    return MONEY_SCALE;
  }
  if (WHOLE_NUMBER_TYPES.includes(name)) {
    return 0;
  }
  if (DECIMAL_TYPES.includes(name)) {
    return decimalScale(args, settings);
  }
  return undefined;
}

// A DECIMAL states its scale in the type (`decimal(16, 2)`; `numeric(10)` means 0) or with dataPrecision and
// dataScale. A bare `decimal`, a dataScale alone or both forms at once give undefined.
function decimalScale(args, settings) {
  const hasPrecisionSettings = settings.dataPrecision !== undefined || settings.dataScale !== undefined;
  if (args !== undefined) {
    if (hasPrecisionSettings || args.length > 2) {
      return undefined;
    }
    return args.length === 2 ? args[1] : 0;
  }
  if (Number.isInteger(settings.dataPrecision) && Number.isInteger(settings.dataScale)) {
    return settings.dataScale;
  }
  return undefined;
}

// Rounds the 15-digit decimal value of a finite number to `scale` decimals, half away from zero.
function roundToScale(value, scale) {
  // The 15 significant digits a double keeps, as `d.dddddddddddddd` and a power of ten.
  const [digits, exponent] = Math.abs(value).toExponential(14).split('e');
  if (14 - Number(exponent) <= scale) {
    // No digit of the 15 is past the scale.
    return value;
  }
  // Move the decimal point in the text, not by multiplying: 1.005 becomes exactly 100.5, where 1.005 * 100 is
  // 100.49999999999999. The shifted value is below 10^14, so Math.round works on it exactly.
  const shifted = Number(digits + 'e' + (Number(exponent) + scale));
  const rounded = Number(Math.round(shifted) + 'e-' + scale);
  return value < 0 && rounded !== 0 ? -rounded : rounded;
}

function isBigInt(num) {
  if (num > 2147483647 && num <= 9223372036854775807) return true;
  if (num < -2147483648 && num >= -9223372036854775808) return true;
  return false;
}

MsSQL.prototype.disconnect = function disconnect(cb) {
  this.client.close(cb);
};

// MsSQL.prototype.command = function (sql, callback) {
//     return this.execute(sql, callback);
// };

// params
// descr = {
//   model: ...
//   properties: ...
//   settings: ...
// }
MsSQL.prototype.define = function(modelDefinition) {
  if (!modelDefinition.settings) {
    modelDefinition.settings = {};
  }

  this._models[modelDefinition.model.modelName] = modelDefinition;

  // track database index names for this model
  this._idxNames[modelDefinition.model.modelName] = [];
};

MsSQL.prototype.getPlaceholderForValue = function(key) {
  return '@param' + key;
};

MsSQL.prototype.buildInsertDefaultValues = function(model, data, options) {
  return 'DEFAULT VALUES';
};

MsSQL.prototype.buildInsertInto = function(model, fields, options) {
  const stmt = this.invokeSuper('buildInsertInto', model, fields, options);
  const idName = this.idName(model);

  stmt.sql = idName ? (MsSQL.newline +
    'DECLARE @insertedIds TABLE (id ' + this.columnDataType(model, idName) + ')' +
    MsSQL.newline) + stmt.sql : stmt.sql;

  if (idName) {
    stmt.merge(
      'OUTPUT INSERTED.' +
      this.columnEscaped(model, idName) +
      ' into @insertedIds',
    );
  }
  return stmt;
};

MsSQL.prototype.buildInsert = function(model, data, options) {
  const idName = this.idName(model);
  const prop = this.getPropertyDefinition(model, idName);
  const isIdentity = (prop && prop.type === Number && prop.generated !== false);
  if (isIdentity && data[idName] == null) {
    // remove the pkid column if it's in the data, since we're going to insert a
    // new record, not update an existing one.
    delete data[idName];
    // delete the hardcoded id property that jugglindb automatically creates
    // delete data.id;
  }

  const stmt = this.invokeSuper('buildInsert', model, data, options);
  const tblName = this.tableEscaped(model);

  if (isIdentity && data[idName] != null) {
    stmt.sql = 'SET IDENTITY_INSERT ' + tblName + ' ON;' + MsSQL.newline +
      stmt.sql;
  }
  if (isIdentity && data[idName] != null) {
    stmt.sql += MsSQL.newline + 'SET IDENTITY_INSERT ' + tblName + ' OFF;' +
      MsSQL.newline;
  }
  if (idName) {
    stmt.sql += MsSQL.newline + 'SELECT id AS insertId from @insertedIds' + MsSQL.newline;
  }

  return stmt;
};

MsSQL.prototype.getInsertedId = function(model, info) {
  return info && info.length > 0 && info[0].insertId;
};

MsSQL.prototype.buildDelete = function(model, where, options) {
  const stmt = this.invokeSuper('buildDelete', model, where, options);
  stmt.merge(';SELECT @@ROWCOUNT as count', '');
  return stmt;
};

MsSQL.prototype.buildReplace = function(model, where, data, options) {
  const stmt = this.invokeSuper('buildReplace', model, where, data, options);
  stmt.merge(';SELECT @@ROWCOUNT as count', '');
  return stmt;
};

MsSQL.prototype.getCountForAffectedRows = function(model, info) {
  const affectedCountQueryResult = info && info[0];
  if (!affectedCountQueryResult) {
    return undefined;
  }
  const affectedCount = typeof affectedCountQueryResult.count === 'number' ?
    affectedCountQueryResult.count : undefined;
  return affectedCount;
};

MsSQL.prototype.buildUpdate = function(model, where, data, options) {
  const stmt = this.invokeSuper('buildUpdate', model, where, data, options);
  stmt.merge(';SELECT @@ROWCOUNT as count', '');
  return stmt;
};

// Convert to ISO8601 format YYYY-MM-DDThh:mm:ss[.mmm]
function dateToMsSql(val) {
  const dateStr = val.getUTCFullYear() + '-' +
    fillZeros(val.getUTCMonth() + 1) + '-' +
    fillZeros(val.getUTCDate()) +
    'T' + fillZeros(val.getUTCHours()) + ':' +
    fillZeros(val.getUTCMinutes()) + ':' +
    fillZeros(val.getUTCSeconds()) + '.';

  let ms = val.getUTCMilliseconds();
  if (ms < 10) {
    ms = '00' + ms;
  } else if (ms < 100) {
    ms = '0' + ms;
  } else {
    ms = '' + ms;
  }
  return dateStr + ms;

  function fillZeros(v) {
    return v < 10 ? '0' + v : v;
  }
}

function escape(val) {
  if (val === undefined || val === null) {
    return 'NULL';
  }

  switch (typeof val) {
    case 'boolean':
      return (val) ? 1 : 0;
    case 'number':
      return val + '';
  }

  if (typeof val === 'object') {
    val = (typeof val.toISOString === 'function') ?
      val.toISOString() :
      val.toString();
  }

  val = val.replace(/[\0\n\r\b\t\\\'\"\x1a]/g, function(s) {
    switch (s) {
      case '\0':
        return '\\0';
      case '\n':
        return '\\n';
      case '\r':
        return '\\r';
      case '\b':
        return '\\b';
      case '\t':
        return '\\t';
      case '\x1a':
        return '\\Z';
      case "\'":
        return "''"; // For sql server, double quote
      case '"':
        return s; // For oracle
      default:
        return '\\' + s;
    }
  });
  // return "q'#"+val+"#'";
  return "N'" + val + "'";
}

MsSQL.prototype.toColumnValue = function(prop, val) {
  if (val == null) {
    return null;
  }
  if (prop.type === String) {
    return String(val);
  }
  if (prop.type === Number) {
    // A fraction is bound as FLOAT, which ranks above REAL: `realColumn = 0.1` would widen the stored REAL to
    // 0.100000001490116 and miss the row. Casting the value keeps the comparison in REAL, as before.
    if (isRealColumn(prop) && typeof val === 'number' && Number.isFinite(val) && !Number.isInteger(val)) {
      return new ParameterizedSQL('CAST(? AS REAL)', [val]);
    }
    return val;
  }

  if (prop.type === Date || prop.type.name === 'Timestamp') {
    if (!val.toUTCString) {
      val = new Date(val);
    }
    val = dateToMsSql(val);
    return val;
  }

  if (prop.type === Boolean) {
    if (val) {
      return true;
    } else {
      return false;
    }
  }

  return this.serializeObject(val);
};

MsSQL.prototype.fromColumnValue = function(prop, val) {
  if (val == null) {
    return val;
  }
  const type = prop && prop.type;
  if (type === Boolean) {
    val = !!val; // convert to a boolean type from number
  }
  if (type === Date) {
    if (!(val instanceof Date)) {
      val = new Date(val.toString());
    }
  }
  return val;
};

// Inside a [...] identifier T-SQL treats only ']' as special, written ']]' (what QUOTENAME(x, '[') does). Without
// that doubling a name holding ']' closes the identifier early and the rest of it becomes SQL, which an ORDER BY
// value reaches: the juggler checks only the ASC/DESC direction of an order entry, never the field name.
MsSQL.prototype.escapeName = function(name) {
  return '[' + String(name).replace(/\./g, '_').replace(/]/g, ']]') + ']';
};

MsSQL.prototype.getDefaultSchemaName = function() {
  return 'dbo';
};

MsSQL.prototype.tableEscaped = function(model) {
  return this.escapeName(this.schema(model)) + '.' +
    this.escapeName(this.table(model));
};

MsSQL.prototype.applySqlChanges = function(model, pendingChanges, cb) {
  const self = this;
  if (pendingChanges.length) {
    const alterTable = (pendingChanges[0].substring(0, 10) !==
    'DROP INDEX' && pendingChanges[0].substring(0, 6) !== 'CREATE');
    let thisQuery = alterTable ? 'ALTER TABLE ' + self.tableEscaped(model) : '';
    let ranOnce = false;
    pendingChanges.forEach(function(change) {
      if (ranOnce) {
        thisQuery = thisQuery + ' ';
      }
      thisQuery = thisQuery + ' ' + change;
      ranOnce = true;
    });
    self.execute(thisQuery, cb);
  }
};

function buildLimit(limit, offset) {
  if (isNaN(offset)) {
    offset = 0;
  }
  let sql = 'ORDER BY RowNum OFFSET ' + offset + ' ROWS';
  if (limit >= 0) {
    sql += ' FETCH NEXT ' + limit + ' ROWS ONLY';
  }
  return sql;
}

MsSQL.prototype.buildColumnNames = function(model, filter, options) {
  let columnNames = this.invokeSuper('buildColumnNames', model, filter);
  if (filter.limit || filter.offset || filter.skip) {
    const orderBy = this.buildOrderBy(model, filter.order);
    let orderClause = '';
    let partitionByClause = '';
    if (options && options.partitionBy) {
      partitionByClause = 'PARTITION BY ' + this.columnEscaped(model, options.partitionBy);
    }
    if (orderBy) {
      orderClause = 'OVER (' + partitionByClause + ' ' + orderBy + ') ';
    } else {
      orderClause = 'OVER (' + partitionByClause + ' ' + 'ORDER BY (SELECT 1)) ';
    }
    columnNames += ',ROW_NUMBER() ' + orderClause + 'AS RowNum';
  }
  return columnNames;
};

MsSQL.prototype.buildSelect = function(model, filter, options) {
  if (!filter.order) {
    const idNames = this.idNames(model);
    if (idNames && idNames.length) {
      filter.order = idNames;
    }
  }

  let selectStmt = new ParameterizedSQL('SELECT ' +
    this.buildColumnNames(model, filter, options) +
    ' FROM ' + this.tableEscaped(model));

  if (filter) {
    if (filter.where) {
      const whereStmt = this.buildWhere(model, filter.where);
      selectStmt.merge(whereStmt);
    }

    if (filter.limit || filter.skip || filter.offset) {
      selectStmt = this.applyPagination(
        model, selectStmt, filter,
      );
    } else {
      if (filter.order) {
        selectStmt.merge(this.buildOrderBy(model, filter.order));
      }
    }
  }
  return this.parameterize(selectStmt);
};

MsSQL.prototype.applyPagination =
  function(model, stmt, filter) {
    const offset = filter.offset || filter.skip || 0;
    if (this.settings.supportsOffsetFetch) {
      // SQL 2012 or later
      // http://technet.microsoft.com/en-us/library/gg699618.aspx
      const limitClause = buildLimit(filter.limit, filter.offset || filter.skip);
      return stmt.merge(limitClause);
    } else {
      // SQL 2005/2008
      // http://blog.sqlauthority.com/2013/04/14/sql-server-tricks-for-row-offset-and-paging-in-various-versions-of-sql-server/
      let paginatedSQL = 'SELECT * FROM (' + stmt.sql + MsSQL.newline +
        ') AS S' + MsSQL.newline + ' WHERE S.RowNum > ' + offset;

      if (filter.limit !== -1) {
        paginatedSQL += ' AND S.RowNum <= ' + (offset + filter.limit);
      }

      stmt.sql = paginatedSQL + MsSQL.newline;
      return stmt;
    }
  };

MsSQL.prototype.buildExpression = function(columnName, operator, operatorValue,
  propertyDefinition) {
  // LIKE compares text: bind the value itself, not the CAST(? AS REAL) that toColumnValue gives a REAL column.
  const likeValue = operatorValue instanceof ParameterizedSQL ? operatorValue.params[0] : operatorValue;
  switch (operator) {
    case 'like':
      return new ParameterizedSQL(columnName + " LIKE ? ESCAPE '\\'",
        [likeValue]);
    case 'nlike':
      return new ParameterizedSQL(columnName + " NOT LIKE ? ESCAPE '\\'",
        [likeValue]);
    case 'regexp':
      g.warn('{{Microsoft SQL Server}} does not support the regular ' +
          'expression operator');
    default:
      // invoke the base implementation of `buildExpression`
      return this.invokeSuper('buildExpression', columnName, operator,
        operatorValue, propertyDefinition);
  }
};

MsSQL.prototype.ping = function(cb) {
  this.execute('SELECT 1 AS result', cb);
};

require('./discovery')(MsSQL, mssql);
require('./migration')(MsSQL, mssql);
require('./transaction')(MsSQL, mssql);
