// Copyright IBM Corp. 2015,2019. All Rights Reserved.
// Node module: loopback-connector-mssql
// This file is licensed under the MIT License.
// License text available at https://opensource.org/licenses/MIT

'use strict';
// Runs with `node --test test/unit` and needs no database: the data source never connects.
const {describe, it} = require('node:test');
const assert = require('node:assert');
const {DataSource} = require('loopback-datasource-juggler');

const ds = new DataSource(require('../../lib/mssql'), {lazyConnect: true});
ds.define('Rate', {
  id: {type: Number, id: true},
  rate: {type: Number},
  name: {type: String},
});
const connector = ds.connector;

// The field of an ORDER BY entry reaches the connector as written: loopback-datasource-juggler checks only the
// ASC/DESC direction. Spaces are written /**/ because an entry whose second token is not a direction is refused
// before it gets here.
const INJECTION = 'rate]/**/UNION/**/SELECT/**/DB_NAME()/**/[rate';

describe('escapeName doubles a closing bracket', function() {
  it('writes ] as ]], so the name cannot leave the identifier', function() {
    assert.strictEqual(connector.escapeName('a]b'), '[a]]b]');
    assert.strictEqual(connector.escapeName(']'), '[]]]');
    assert.strictEqual(connector.escapeName('a]]b'), '[a]]]]b]');
  });

  it('still turns a dot into an underscore and leaves a plain name alone', function() {
    assert.strictEqual(connector.escapeName('a.b'), '[a_b]');
    assert.strictEqual(connector.escapeName('rate'), '[rate]');
    assert.strictEqual(connector.escapeName('a].b'), '[a]]_b]');
  });

  it('leaves [ alone: only ] ends an identifier', function() {
    assert.strictEqual(connector.escapeName('a[b'), '[a[b]');
  });

  it('takes a name that is not a string', function() {
    assert.strictEqual(connector.escapeName(123), '[123]');
  });
});

describe('an injected ORDER BY field stays inside the identifier', function() {
  it('escapes the payload in the ORDER BY clause', function() {
    const orderBy = connector.buildOrderBy('Rate', INJECTION + ' ASC');

    assert.strictEqual(orderBy, 'ORDER BY [rate]]/**/UNION/**/SELECT/**/DB_NAME()/**/[rate] ASC');
    assert.ok(!/[^\]]\][^\]]/.test(orderBy.slice('ORDER BY ['.length, -' ASC'.length)),
      'no single ] is left inside the identifier');
  });

  it('escapes it in the SELECT the connector sends', function() {
    const select = connector.buildSelect('Rate', {order: INJECTION + ' ASC'});

    assert.ok(select.sql.includes('[rate]]/**/UNION/**/SELECT/**/DB_NAME()/**/[rate] ASC'), select.sql);
    assert.ok(!select.sql.includes('[rate] UNION'), select.sql);
  });

  it('escapes it in the ROW_NUMBER() clause a paged SELECT builds', function() {
    const select = connector.buildSelect('Rate', {order: INJECTION + ' ASC', offset: 10, limit: 5});

    assert.ok(select.sql.includes('[rate]]/**/UNION/**/SELECT/**/DB_NAME()/**/[rate] ASC'), select.sql);
  });

  it('leaves an ordinary order clause as it was', function() {
    assert.strictEqual(connector.buildOrderBy('Rate', 'rate ASC'), 'ORDER BY [rate] ASC');
    assert.strictEqual(connector.buildOrderBy('Rate', ['rate ASC', 'name DESC']), 'ORDER BY [rate] ASC,[name] DESC');
    assert.strictEqual(connector.buildOrderBy('Rate', 'rate'), 'ORDER BY [rate]');
  });
});

describe('a table or schema name with a bracket is escaped too', function() {
  it('escapes both parts of the table name', function() {
    ds.define('Odd', {id: {type: Number, id: true}}, {mssql: {schema: 'db]o', table: 'ra]te'}});

    assert.strictEqual(connector.tableEscaped('Odd'), '[db]]o].[ra]]te]');
  });
});
