package shop

type Cart struct{}

func (c *Cart) AddItem(item string) string {
	return helper(item)
}

func helper(item string) string {
	return item
}
