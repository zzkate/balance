import { GraphQLScalarType, Kind, ValueNode } from 'graphql';
import { registerDecorator, ValidationOptions } from 'class-validator';
import type { DecimalValue } from '../wallet/money.js';
import { formatMoney, isMoneyText, MAX_AMOUNT } from '../wallet/money.js';

/**
 * Reads "12.34" into the canonical text of that amount ("12.50" stays
 * "12.50", "12.5" becomes "12.50"). Values that are not money are a GraphQL
 * error, before any resolver runs.
 */
function fromWire(text: unknown): string {
  if (!isMoneyText(text)) {
    throw new TypeError(
      `"${String(text)}" is not a money amount: write it with at most two decimals, like "12.34"`,
    );
  }
  return formatMoney(text);
}

/**
 * Money in the API: a decimal with at most two decimals, passed as a string
 * ("12.34"). The text is kept as it is until the wallet parses it into an
 * exact decimal, so no binary floating point ever touches an amount.
 */
export const DecimalScalar = new GraphQLScalarType<DecimalValue, string>({
  name: 'Decimal',
  description: 'Money with at most two decimals, passed as a string: "12.34"',
  serialize: (amount) => formatMoney(amount as DecimalValue),
  // Variables may carry a JSON number; its text is exact for money.
  parseValue: (value) => fromWire(String(value)),
  parseLiteral: (ast: ValueNode) => {
    if (
      ast.kind === Kind.STRING ||
      ast.kind === Kind.INT ||
      ast.kind === Kind.FLOAT
    ) {
      return fromWire(ast.value);
    }
    throw new TypeError('Money must be given as a decimal string like "12.34"');
  },
});

/** class-validator rule for a money input: what `DecimalScalar` hands over. */
export function IsMoney(options?: ValidationOptions): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isMoney',
      target: target.constructor,
      propertyName: String(propertyKey),
      options,
      validator: {
        validate: isMoneyText,
        defaultMessage: () =>
          `must be greater than 0 and at most ${MAX_AMOUNT.toString()}, with at most two decimals`,
      },
    });
  };
}
