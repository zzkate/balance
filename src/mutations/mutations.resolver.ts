import { Args, Mutation, Resolver } from '@nestjs/graphql';
import {
  DepositInput,
  DepositResult,
  TransferInput,
  TransferResult,
  WithdrawInput,
  WithdrawResult,
} from '../models/models.js';
import { WalletService } from '../wallet/wallet.service.js';

@Resolver()
export class MutationsResolver {
  constructor(private readonly wallet: WalletService) {}

  @Mutation(() => DepositResult, {
    description: 'Puts money into an account from outside the system.',
  })
  deposit(@Args('input') input: DepositInput): Promise<DepositResult> {
    return this.wallet.deposit(input);
  }

  @Mutation(() => WithdrawResult, {
    description:
      'Takes money out of an account, within what is available. Otherwise BAD_REQUEST.',
  })
  withdraw(@Args('input') input: WithdrawInput): Promise<WithdrawResult> {
    return this.wallet.withdraw(input);
  }

  @Mutation(() => TransferResult, {
    description:
      'Moves money from one account to another of the same currency, within what is available.',
  })
  transfer(@Args('input') input: TransferInput): Promise<TransferResult> {
    return this.wallet.transfer(input);
  }
}
