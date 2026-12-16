<?php
class Cart {
    public function addItem($item) {
        return helper($item);
    }
}

function helper($item) {
    return $item;
}
