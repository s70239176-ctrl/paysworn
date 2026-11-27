// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SafeTransfer} from "../SafeTransfer.sol";

/// @notice TESTNET ONLY. Stands in for Textile FX's LimitOrderReactor on Celo Sepolia (Textile has
/// no Celo testnet). It keeps the properties Paysworn's safety design relies on:
///  - a quote is signed offchain by the maker and is bound to one taker (msg.sender);
///  - it carries a deadline and a single-use nonce;
///  - the reactor pulls tokenIn from the taker via an allowance the taker's OWNER set, and pays
///    tokenOut from maker inventory held here.
/// On mainnet Paysworn calls the real Textile reactor with Textile's signed orders instead.
contract MockReactor {
    using SafeTransfer for address;

    struct Quote {
        address taker;
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 amountOut;
        uint256 deadline;
        uint256 nonce;
    }

    address public immutable maker;
    mapping(uint256 => bool) public nonceUsed;

    event Filled(address indexed taker, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, uint256 nonce);

    error NotTaker();
    error Expired();
    error NonceUsed();
    error BadSignature();

    constructor(address maker_) {
        maker = maker_;
    }

    function quoteDigest(Quote calldata q) public view returns (bytes32) {
        bytes32 h = keccak256(abi.encode(block.chainid, address(this), q));
        return keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
    }

    function fill(Quote calldata q, bytes calldata sig) external {
        if (msg.sender != q.taker) revert NotTaker();
        if (block.timestamp > q.deadline) revert Expired();
        if (nonceUsed[q.nonce]) revert NonceUsed();
        if (_recover(quoteDigest(q), sig) != maker) revert BadSignature();
        nonceUsed[q.nonce] = true;
        q.tokenIn.safeTransferFrom(q.taker, maker, q.amountIn);
        q.tokenOut.safeTransfer(q.taker, q.amountOut);
        emit Filled(q.taker, q.tokenIn, q.tokenOut, q.amountIn, q.amountOut, q.nonce);
    }

    function _recover(bytes32 digest, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        // reject malleable high-s signatures
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) return address(0);
        return ecrecover(digest, v, r, s);
    }
}
