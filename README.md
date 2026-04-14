# Haven1 FeeContract — PoCs

Two reproducible Hardhat tests for findings submitted to the Haven1 Immunefi
program against `FeeContract` (deployed at
`0x716ED8C844495aBf237C170E0a0a7b7a9566dBf6` on Haven1 mainnet).

The repository is a clone of the official
[`haven1network/contracts-core-bug-bounty`](https://github.com/haven1network/contracts-core-bug-bounty)
source — only `test/PoC_*.test.ts`, `contracts/test/PoCSelfishContract.sol`,
and the GitHub Actions workflow at `.github/workflows/test.yml` were added.
No project source files were modified.

## Reproduce locally

```bash
npm ci
npx hardhat compile
npx hardhat test test/PoC_PermissionlessGraceContract.test.ts test/PoC_MissingPreDistribution.test.ts
```

Or just run the standard hardhat test runner: `npx hardhat test`.

## Findings

### 1. `setGraceContract()` permissionless self-registration

**Source:** `contracts/fee/FeeContract.sol:508-511`

```solidity
function setGraceContract(bool status_) external {
    _graceContracts[msg.sender] = status_;
    emit GraceContractSet(msg.sender, status_);
}
```

No `onlyRole`, no `onlyOwner`, no caller validation. Any EOA or contract can
register itself as a grace contract.  Grace contracts receive
`min(_feePrior, _fee)` during the 24h grace period after each `updateFee()`.
The admin has no function to revoke another address's grace status because
`setGraceContract` only writes `msg.sender` — fix requires a contract upgrade.

PoC: `test/PoC_PermissionlessGraceContract.test.ts` (3 tests):

- An unauthorized EOA self-registers
- An unauthorized contract self-registers from its own constructor
  (`contracts/test/PoCSelfishContract.sol`)
- Verification that `setGraceContract(bool)` takes no target address — admin
  cannot revoke

### 2. `adjustChannel()` / `adjustChannelWeight()` missing `_distributeFees()`

**Source:** `contracts/fee/FeeContract.sol`

| Function | Line | Pre-distributes? |
|---|---|---|
| `addChannel`         | 319 | ✅ yes (line 330) |
| `removeChannel`      | 388 | ✅ yes (line 393) |
| `adjustChannel`      | 343 | ❌ **no**         |
| `adjustChannelWeight`| 369 | ❌ **no**         |

When `adjust*` is called while the contract holds accrued fees, those fees
are subsequently distributed at the NEW weights — i.e. retroactively, at
weights they were never earned under.

PoC: `test/PoC_MissingPreDistribution.test.ts` (3 tests):

- 100 H1 accrued at 90/10 weights → `adjustChannelWeight` flips channel A
  to 10 → `forceDistributeFees` → channel A receives 50, channel B receives
  50. **40 H1 is misallocated.**
- Sibling `addChannel` is shown to pre-distribute correctly (control case).
- `adjustChannel` reproduces the same bug class via channel replacement.
