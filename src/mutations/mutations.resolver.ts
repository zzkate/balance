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

  @Mutation(() => DepositResult)
  deposit(@Args('input') input: DepositInput): Promise<DepositResult> {
    return this.wallet.deposit(input);
  }

  @Mutation(() => WithdrawResult)
  withdraw(@Args('input') input: WithdrawInput): Promise<WithdrawResult> {
    return this.wallet.withdraw(input);
  }

  @Mutation(() => TransferResult)
  transfer(@Args('input') input: TransferInput): Promise<TransferResult> {
    return this.wallet.transfer(input);
  }
}
