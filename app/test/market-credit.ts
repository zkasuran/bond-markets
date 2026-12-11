import { Linking, Text } from "react-native";
import { act, type ReactTestInstance } from "react-test-renderer";

const LABEL = "Powered by Coingecko API";
const URL = "https://www.coingecko.com/en/api/?utm_source=bond-markets&utm_medium=referral";

export function expectSingleMarketCredit(root: ReactTestInstance) {
  const links = root.findAllByType(Text).filter(({ props }) => props.children === LABEL);
  expect(links).toHaveLength(1);
  const [link] = links;
  expect(link.props.accessibilityRole).toBe("link");
  const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
  try {
    act(() => link.props.onPress());
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith(URL);
  } finally {
    openURL.mockRestore();
  }
}
