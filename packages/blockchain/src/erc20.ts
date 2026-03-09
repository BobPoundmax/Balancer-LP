/**
 * ERC20 helpers for token approvals (e.g. before NPM.mint).
 */
import { Interface } from 'ethers';

const ERC20_ABI = [
  'function approve(address spender, uint256 amount) external returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
];
const ERC20_IFACE = new Interface(ERC20_ABI);

/**
 * Encodes ERC20 approve(spender, amount) calldata.
 * Used by the execution worker to batch approve + mint in one userOp.
 */
export function encodeApprove(spender: string, amount: bigint): string {
  return ERC20_IFACE.encodeFunctionData('approve', [spender, amount]);
}
