/**
 * `virtual:vestry/custom-pages` in the tests: one page, built from
 * `vestrycms/panel` as a site's would be.
 */
import {
  Button,
  Link,
  Route,
  Routes,
  TopBar,
  usePage,
  usePageMutation,
  usePageQuery,
  useParams,
} from "../../src/ui/panel.js";

function List() {
  const { label, base } = usePage();
  const { data } = usePageQuery<{ orders: string[] }>("orders");
  const add = usePageMutation<string>(
    (name) => ({ path: "orders", body: { name } }),
    { success: "Added." },
  );
  return (
    <>
      <TopBar title={label} />
      {data?.orders.map((o) => (
        <Link key={o} to={`${base}/${o}`}>
          {o}
        </Link>
      ))}
      <Button onClick={() => add.mutate("second")}>Add</Button>
      <Button onClick={() => add.mutate("")}>Add nothing</Button>
    </>
  );
}

function Order() {
  return <p>Order {useParams().id}</p>;
}

const Page = () => (
  <Routes>
    <Route index element={<List />} />
    <Route path=":id" element={<Order />} />
  </Routes>
);

const Broken = () => {
  throw new Error("Out of paper");
};

export default {
  orders: () => Promise.resolve({ default: Page }),
  broken: () => Promise.resolve({ default: Broken }),
};
