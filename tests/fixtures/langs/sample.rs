pub struct Cart;

impl Cart {
    pub fn add_item(&self, item: &str) -> String {
        helper(item)
    }
}

fn helper(item: &str) -> String {
    item.to_string()
}
