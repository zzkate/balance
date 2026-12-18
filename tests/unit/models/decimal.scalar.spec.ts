import { describe, expect, it } from '@jest/globals';
import { BadRequestException, type ArgumentMetadata } from '@nestjs/common';
import { Kind, type ValueNode } from 'graphql';
import { Prisma } from '../../../src/generated/prisma/client.js';
import { DepositInput } from '../../../src/models/models.js';
import { DecimalScalar } from '../../../src/models/decimal.scalar.js';
import { buildValidationPipe } from '../../../src/common/validation.pipe.js';
import { failureOf } from '../../helpers.js';

/** A literal node of the given kind; only `kind` and `value` matter to the scalar. */
const literal = (kind: Kind, value: string): ValueNode =>
  ({ kind, value }) as ValueNode;

describe('Decimal scalar', () => {
  describe('serialize', () => {
    it.each([
      ['a Decimal', new Prisma.Decimal('1.5'), '1.50'],
      ['text from a query', '12.345', '12.35'],
      ['a number', 7, '7.00'],
    ])('writes %s with two decimals', (_label, value, text) => {
      expect(DecimalScalar.serialize(value)).toBe(text);
    });
  });

  describe('parseValue', () => {
    it('keeps valid money in canonical form', () => {
      expect(DecimalScalar.parseValue('12.5')).toBe('12.50');
      expect(DecimalScalar.parseValue('0.30')).toBe('0.30');
      expect(DecimalScalar.parseValue(12)).toBe('12.00');
    });

    it.each(['0', '-1', '1.005', '1e3', 'abc'])('rejects "%s"', (value) => {
      expect(() => DecimalScalar.parseValue(value)).toThrow(
        'is not a money amount',
      );
    });
  });

  describe('parseLiteral', () => {
    it.each([
      ['a string', Kind.STRING, '12.5', '12.50'],
      ['an int', Kind.INT, '100', '100.00'],
      ['a float', Kind.FLOAT, '0.1', '0.10'],
    ])('reads %s', (_label, kind, value, text) => {
      expect(DecimalScalar.parseLiteral(literal(kind, value))).toBe(text);
    });

    it.each([Kind.BOOLEAN, Kind.OBJECT, Kind.LIST, Kind.NULL])(
      'rejects a %s literal',
      (kind) => {
        expect(() => DecimalScalar.parseLiteral(literal(kind, 'x'))).toThrow(
          'Money must be given',
        );
      },
    );
  });
});

describe('money inputs through the validation pipe', () => {
  const metadata: ArgumentMetadata = {
    type: 'body',
    metatype: DepositInput,
    data: 'input',
  };

  it('passes a valid input through with the canonical amount', async () => {
    const input = await buildValidationPipe().transform(
      { accountId: 1, amount: '12.50' },
      metadata,
    );

    expect(input).toEqual({ accountId: 1, amount: '12.50' });
  });

  it.each(['0', '-1', '1.005', '1000000000.01'])(
    'names the field for "%s"',
    async (amount) => {
      const failure = await failureOf(() =>
        buildValidationPipe().transform({ accountId: 1, amount }, metadata),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toContain('amount');
      expect(failure.message).toContain('at most two decimals');
    },
  );

  it('names any other invalid field', async () => {
    const failure = await failureOf(() =>
      buildValidationPipe().transform(
        { accountId: 0, amount: '1', idempotencyKey: '' },
        metadata,
      ),
    );

    expect(failure.message).toContain('accountId');
    expect(failure.message).toContain('idempotencyKey');
  });

  it('rejects fields the input type does not declare', async () => {
    const failure = await failureOf(() =>
      buildValidationPipe().transform(
        { accountId: 1, amount: '1', tip: '5' },
        metadata,
      ),
    );

    expect(failure.message).toContain('tip');
  });
});
