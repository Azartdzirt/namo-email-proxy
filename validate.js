'use strict';

class BadRequest extends Error {}

function optionalString(value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new BadRequest(`${name} должен быть строкой`);
  return value;
}

function requireString(value, name) {
  const result = optionalString(value, name);
  if (!result) throw new BadRequest(`${name} обязателен`);
  return result;
}

// Число из запроса; пустое значение → fallback
function integer(value, name, { fallback, min, max }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new BadRequest(`${name} должен быть целым числом от ${min} до ${max}`);
  }
  return n;
}

// Адрес(а): строка или массив строк
function addresses(value, name) {
  if (Array.isArray(value)) {
    const list = value.map((item) => requireString(item, name));
    return list.length ? list : undefined;
  }
  return optionalString(value, name);
}

module.exports = { BadRequest, optionalString, requireString, integer, addresses };
