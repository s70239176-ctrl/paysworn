// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeTransfer} from "./SafeTransfer.sol";

/// @title PayeeLock
/// @notice Pins WHO gets paid, HOW MUCH, and HOW OFTEN — onchain — for a payer's standing pacts.
///
/// Altana session keys can restrict which contract and function an agent calls, but not the call's
/// arguments, so a key allowed to call `token.transfer` could pay anyone. Paysworn's Payer session
/// is allowed to call only `PayeeLock.pay(pactId)`. This contract then pulls exactly
/// `amountPerPayment` of `token` from the caller (the payer's own wallet) to the pact's fixed payee,
/// at most once per `minInterval`, until `expiry`. A leaked Payer key can therefore only ever pay
/// the right person the right amount on schedule.
///
/// The contract never holds funds: the payer grants it a bounded ERC-20 allowance, which is also a
/// lifetime cap. Anyone can read a pact, so a payee can verify their mandate before relying on it.
contract PayeeLock {
    using SafeTransfer for address;

    struct Pact {
        address payer; //    the wallet that funds payments (msg.sender at creation)
        address payee; //    fixed recipient
        address token; //    local-currency stablecoin paid out
        uint128 amountPerPayment;
        uint32 minInterval; // seconds between payments
        uint64 expiry; //     unix seconds; no payments at or after this time
        uint64 lastPaidAt; // 0 until the first payment
        uint32 paymentsMade;
        bool cancelled;
    }

    Pact[] internal _pacts;

    event PactCreated(
        uint256 indexed pactId,
        address indexed payer,
        address indexed payee,
        address token,
        uint256 amountPerPayment,
        uint256 minInterval,
        uint256 expiry
    );
    event PactPaid(uint256 indexed pactId, address indexed payee, uint256 amount, uint256 paymentNumber);
    event PactCancelled(uint256 indexed pactId);

    error InvalidPact();
    error NotPayer();
    error PactInactive();
    error TooSoon(uint256 nextPayableAt);

    /// @notice Create a pact paid from msg.sender's own balance.
    function createPact(address payee, address token, uint128 amountPerPayment, uint32 minInterval, uint64 expiry)
        external
        returns (uint256 pactId)
    {
        if (payee == address(0) || payee == msg.sender || token.code.length == 0) revert InvalidPact();
        if (amountPerPayment == 0 || minInterval == 0 || expiry <= block.timestamp) revert InvalidPact();
        pactId = _pacts.length;
        _pacts.push(
            Pact({
                payer: msg.sender,
                payee: payee,
                token: token,
                amountPerPayment: amountPerPayment,
                minInterval: minInterval,
                expiry: expiry,
                lastPaidAt: 0,
                paymentsMade: 0,
                cancelled: false
            })
        );
        emit PactCreated(pactId, msg.sender, payee, token, amountPerPayment, minInterval, expiry);
    }

    /// @notice Pay one installment. Only the pact's payer wallet can trigger it (its Payer session key
    /// executes this call from that wallet), and funds always go to the fixed payee.
    function pay(uint256 pactId) external {
        Pact storage p = _pact(pactId);
        if (msg.sender != p.payer) revert NotPayer();
        if (p.cancelled || block.timestamp >= p.expiry) revert PactInactive();
        if (p.lastPaidAt != 0 && block.timestamp < uint256(p.lastPaidAt) + p.minInterval) {
            revert TooSoon(uint256(p.lastPaidAt) + p.minInterval);
        }
        p.lastPaidAt = uint64(block.timestamp);
        uint32 n = ++p.paymentsMade;
        p.token.safeTransferFrom(p.payer, p.payee, p.amountPerPayment);
        emit PactPaid(pactId, p.payee, p.amountPerPayment, n);
    }

    /// @notice The payer ends a pact. Irreversible.
    function cancelPact(uint256 pactId) external {
        Pact storage p = _pact(pactId);
        if (msg.sender != p.payer) revert NotPayer();
        if (p.cancelled) revert PactInactive();
        p.cancelled = true;
        emit PactCancelled(pactId);
    }

    function pact(uint256 pactId) external view returns (Pact memory) {
        return _pact(pactId);
    }

    function pactCount() external view returns (uint256) {
        return _pacts.length;
    }

    /// @notice When the next installment may be paid (0 if never paid). Reverts if the pact doesn't exist.
    function nextPayableAt(uint256 pactId) external view returns (uint256) {
        Pact storage p = _pact(pactId);
        return p.lastPaidAt == 0 ? 0 : uint256(p.lastPaidAt) + p.minInterval;
    }

    /// @notice True if `pay` would pass every pact rule right now (allowance and balance not included).
    function isPayableNow(uint256 pactId) external view returns (bool) {
        Pact storage p = _pact(pactId);
        if (p.cancelled || block.timestamp >= p.expiry) return false;
        return p.lastPaidAt == 0 || block.timestamp >= uint256(p.lastPaidAt) + p.minInterval;
    }

    function _pact(uint256 pactId) internal view returns (Pact storage) {
        if (pactId >= _pacts.length) revert InvalidPact();
        return _pacts[pactId];
    }
}
